import { createDragContext, createWallIndex, designOf, effectiveRoom, zoneEditRoom, zoneHandles, zoneTarget, type DragContext, type DragOptions, type EditableZone, type Handle } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useAreaEdit, type DragView } from '../areaEdit.store';
import { handleKey } from '../areaEdit/areaEditActions';
import { computeDragView, type DragFrame, type HandleDragSession, type HandleSource, type SourceHandle } from '../areaEdit/handleSource';
import type { PlanRoom } from '../areaEdit/areaEditDraft';
import { useEditorStore } from '../editor.store';
import { releaseZoneDrag, zonesOf } from './designZoneActions';
import { useDesignZoneEdit } from './designZones.store';

/**
 * LV-8e-3 (spec §5, the `HandleSource` note): the ZONE adapter over the 8b `HandleSource` abstraction. The handles are the engine's `zoneHandles`
 * (the 8b handle model on the scratch room), the preview is the 8b `computeDragView` on the same scratch room, and the ONE commit on release is
 * `releaseZoneDrag` (the layer rules once, one editor `commit()`; not the 8b list draft).
 *
 * DECISION (spec problem): the 3D layer is not source-agnostic: its gesture lock (`CameraRig`), its controller teardown and its preview read
 * `areaEdit.store`'s TRANSIENT `gesture` / `drag` fields. The zone session therefore publishes its gesture and preview through those two
 * fields only (no draft, no history, no list); the history stays the editor's own.
 */

const ZONE_LIFT = 0.003;

/** The selected editable zone of the open surface, or undefined. */
function selectedZone(): EditableZone | undefined {
  const { surface, selectedId } = useDesignZoneEdit.getState();
  if (!surface || !selectedId) return undefined;
  const z = zonesOf().find((q) => q.id === selectedId);
  return z && (z.kind === 'FLOOR_ZONE' || z.kind === 'CEILING_ZONE') ? (z as EditableZone) : undefined;
}

/** World y of the plane a zone is drawn on and its handles live on: the resolved top of its level / the plane of its ceiling. */
export function zonePlaneY(zoneId: string): number | null {
  const { room, scene } = useEditorStore.getState();
  const zone = zonesOf().find((z) => z.id === zoneId);
  if (!room || !scene || !zone) return null;
  const design = designOf(effectiveRoom(room, scene));
  if (zone.kind === 'FLOOR_ZONE') return (design.floorFinishes.find((f) => f.zoneId === zoneId)?.elevation ?? (zone as { elevation?: number }).elevation ?? 0) + ZONE_LIFT;
  return design.ceilingZones.find((c) => c.zoneId === zoneId)?.planeY ?? room.ceilingHeight;
}

/** 8b's drag issues speak in area codes; the zone texts are the layer's. */
const zoneWording = (view: DragView): DragView => ({
  ...view,
  issues: view.issues.map((i) => ({ ...i, code: /OUTSIDE/.test(i.code) ? 'DESIGN_ZONE_OUTSIDE_ROOM' : 'DESIGN_ZONE_GEOMETRY' }) as unknown as typeof i),
});

const spec2handle = (spec: { handle: Handle; point: Vec2 }, elevation: number): SourceHandle => ({
  key: handleKey(spec.handle),
  handle: spec.handle,
  point: spec.point,
  elevation,
  role: spec.handle.type === 'edge' || spec.handle.type === 'newVertex' ? 'mid' : 'point',
});

const toOptions = (o: { snap: boolean; metresPerPx: number }, context?: DragContext): DragOptions => (o.snap ? { snap: true, metresPerPx: o.metresPerPx, ...(context ? { context } : {}) } : { snap: false, ...(context ? { context } : {}) });

export const zoneSource: HandleSource = {
  id: 'design-zones',
  handles() {
    const zone = selectedZone();
    const room = useEditorStore.getState().room;
    if (!zone || !room) return [];
    const y = zonePlaneY(zone.id) ?? 0;
    return zoneHandles(room, zonesOf(), zone.id).map((s) => spec2handle(s, y));
  },
  begin(h): HandleDragSession | null {
    const zone = selectedZone();
    const room = useEditorStore.getState().room;
    // One 3D gesture session at a time (the transient fields are shared with the 8b layer).
    if (!zone || !room || useAreaEdit.getState().gesture !== null) return null;
    const zones = zonesOf();
    const { room: scratch, kind } = zoneEditRoom(room, zones, zoneTarget(zone));
    const ctx = createDragContext(scratch, kind, zone.id);
    if (!ctx) return null;
    // The 3D controller reads the 8b snap flag: keep it the zone editor's own choice.
    const snapOn = useDesignZoneEdit.getState().snapOn;
    if (useAreaEdit.getState().snapOn !== snapOn) useAreaEdit.setState({ snapOn });
    const g = useAreaEdit.getState().beginGesture({ kind, areaId: zone.id, handle: h.handle, owner: 'zones' });
    const frame: DragFrame = { room: scratch as unknown as PlanRoom, kind, areaId: zone.id, handle: h.handle, ctx, index: createWallIndex(room) };
    const live = () => useAreaEdit.getState().gesture?.key === g.key;
    const y = zonePlaneY(zone.id) ?? 0;
    return {
      key: g.key,
      elevation: y,
      index: frame.index,
      room: room as PlanRoom,
      move(point, opts) {
        const view = zoneWording(computeDragView(frame, point, toOptions(opts, ctx)));
        if (live()) useAreaEdit.getState().setDrag(view);
        return view;
      },
      release(point, opts) {
        if (!live()) return 'unchanged';
        useAreaEdit.getState().endGesture();
        return releaseZoneDrag(zone.id, h.handle, point, toOptions(opts));
      },
      cancel() {
        if (live()) useAreaEdit.getState().cancelGesture();
      },
    };
  },
};

