import { renderExclude, renderTag } from '../render/renderTags';
import { Html } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { BufferAttribute, BufferGeometry, Vector3, type Group, type LineBasicMaterial, type LineSegments, type Mesh, type MeshBasicMaterial } from 'three';
import { cachedWallIndex, labelsFor } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { useAreaEdit, type DragView } from '../areaEdit.store';
import { areaOf, type PlanRoom } from './areaEditDraft';
import { dragLines } from './AreaDragPreview';
import { draftKindOf } from './AreaEditLayer';
import { DOT_PX, HIT_PX, isEdit3dMode, isTooFlat, metresPerPxAt } from './areaEdit3d';
import { HandleGestures, type PressEvent } from './areaEdit3dController';
import { handleKey } from './areaEditActions';
import { planeElevation, roomListsSource, type HandleSource, type SourceHandle } from './handleSource';
import { labelLines } from './wallLabelText';

const BLUE = '#2563eb';
const GREY = '#6b7280';
const RED = '#b3261e';
/** Static distance labels are drawn only while the zone has at most this many point handles (as in the plan). */
const MAX_STATIC_LABELS = 6;
const Z_RANGE: [number, number] = [5, 0];
const LABEL =
  'pointer-events-none select-none whitespace-pre rounded-lg bg-ink-950/85 px-2 py-0.5 text-[10px] font-semibold leading-tight text-ink-50 shadow';
/** Segment capacity of the preview loop (outline <= 64, holes <= 8 x 32, 2 chords); anything beyond is not drawn. */
const PREVIEW_SEGMENTS = 400;

/** The drawn dots of a handle group go translucent at a flat camera angle (the invisible hit disc stays as it is). */
export function dim(group: Group, flat: boolean): void {
  group.traverse((o) => {
    const m = (o as Mesh).material as MeshBasicMaterial | undefined;
    if (m && m.visible !== false) m.opacity = flat ? 0.3 : 1;
  });
}

/**
 * One handle: a screen-sized disc, a 44 px hit target and a 14 px dot, in a group that is scaled and turned to the camera by the
 * parent's frame loop (no React render). No hooks, so the press wiring is testable by calling it.
 */
// LV-8i: every area-edit 3D handle, preview line and label is an editor helper (also the zone handles, which reuse this machinery).
const AREA_HANDLES_DATA = renderTag('exclude', { heightHandle: 'area' }, 'handle');

export function HandleDisc({
  handle,
  onPress,
  register,
}: {
  handle: SourceHandle;
  onPress: (h: SourceHandle, e: ThreeEvent<PointerEvent>) => void;
  register: (key: string, g: Group | null) => void;
}) {
  const mid = handle.role === 'mid';
  return (
    <group ref={(g: Group | null) => register(handle.key, g)} position={[handle.point[0], handle.elevation, handle.point[1]]} name={`area-handle-${handle.key}`} {...renderExclude('handle')}>
      <mesh
        name="area-handle-hit"
        renderOrder={40}
        onPointerDown={(e: ThreeEvent<PointerEvent>) => onPress(handle, e)}
      >
        <circleGeometry args={[HIT_PX, 24]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh renderOrder={41} raycast={() => null}>
        <circleGeometry args={[DOT_PX + 2, 20]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} depthWrite={false} transparent toneMapped={false} />
      </mesh>
      <mesh renderOrder={42} raycast={() => null} name={mid ? 'area-handle-mid' : 'area-handle-dot'}>
        <circleGeometry args={[mid ? DOT_PX - 2 : DOT_PX, 20]} />
        <meshBasicMaterial color={mid ? GREY : BLUE} depthTest={false} depthWrite={false} transparent toneMapped={false} />
      </mesh>
    </group>
  );
}

/** The selected zone's draft area changes the selection in the list too: the list row and the 3D handles share it. */
function useSyncSelectionFromList(active: boolean): void {
  const hl = useAreaHighlight((s) => s.selectedId);
  const room = useAreaEdit((s) => s.draftRoom);
  useEffect(() => {
    if (!active || !room || !hl) return;
    const cur = useAreaEdit.getState().selected;
    if (hl === cur?.id) return;
    const kind = draftKindOf(hl);
    if (kind) useAreaEdit.getState().select({ kind, id: hl });
  }, [active, hl, room]);
}

/**
 * LV-8b step 4: the 3D "Düzenle" handles of the SELECTED zone (spec §1). Mounted by the viewport behind `VITE_AREA_EDIT` +
 * `VITE_AREA_EDIT_3D`; renders nothing unless the Düzenle toggle is on, a zone is selected and the camera is a 3D mode that offers
 * it. Selection comes from the list row (the same highlight store the plan uses).
 */
export function AreaEditHandles3D({ source = roomListsSource }: { source?: HandleSource }) {
  const mode = useEditorStore((s) => s.cameraMode);
  const readOnly = useEditorStore((s) => s.readOnly);
  const edit3d = useAreaEdit((s) => s.edit3d);
  const hasZone = useAreaEdit((s) => s.draftRoom !== null && s.selected !== null);
  const active = edit3d && !readOnly && isEdit3dMode(mode);
  useSyncSelectionFromList(active);
  // Leaving the modes that offer the handles (or the editor) drops any gesture that is still in the store.
  useEffect(() => {
    // A gesture of the zone editor (LV-8e-3) is not ours to cancel.
    if (!active && useAreaEdit.getState().gesture?.owner !== 'zones') useAreaEdit.getState().cancelGesture();
  }, [active]);
  if (!active || !hasZone) return null;
  return <ActiveHandles source={source} />;
}

/** What `ActiveHandles` re-computes the handles on: the room (wall names for the labels) and a token that changes with the selection and the edited data. */
export interface HandleView {
  room: PlanRoom | null;
  selected: unknown;
}

/** The room-lists view (8b): the draft room and the selected list zone. */
const useRoomListsView = (): HandleView => ({ room: useAreaEdit((s) => s.draftRoom), selected: useAreaEdit((s) => s.selected) });

/**
 * The handles of one source. Exported for the zone adapter of LV-8e-3 (`useView` and `previewY` are its two hooks; the defaults are the 8b room
 * lists, byte-identical behaviour). `previewY` is the world y of the drag-preview outline when the gesture's area is not in the draft room.
 */
export function ActiveHandles({ source, useView = useRoomListsView, previewY }: { source: HandleSource; useView?: () => HandleView; previewY?: () => number | null }) {
  const { t } = useTranslation();
  const { room, selected } = useView();
  const dragging = useAreaEdit((s) => s.gesture !== null);
  // `get` reads the live camera and renderer (they can be replaced, e.g. the ortho / perspective canvas remount).
  const get = useThree((st) => st.get);
  const controller = useMemo(
    () => new HandleGestures({ source, camera: () => get().camera, rect: () => get().gl.domElement.getBoundingClientRect(), controls: () => get().controls as { enabled: boolean } | null }),
    [source, get],
  );
  useEffect(() => {
    controller.start();
    return () => controller.dispose();
  }, [controller]);

  // The handles of the zone, recomputed only when the draft or the selection changes (commit / release), never per move.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `room` and `selected` are the triggers; `source.handles()` reads them from the store
  const handles = useMemo(() => source.handles(), [source, room, selected]);
  const groups = useRef(new Map<string, Group>());
  const wasFlat = useRef(false);
  const world = useMemo(() => new Vector3(), []);

  useFrame(({ camera: cam, gl }) => {
    const h = gl.domElement.clientHeight || 1;
    const flat = isTooFlat(cam);
    useAreaEdit.getState().setLowAngle3d(flat);
    const gk = useAreaEdit.getState().gesture?.handle;
    for (const hd of handles) {
      const g = groups.current.get(hd.key);
      if (!g) continue;
      g.quaternion.copy(cam.quaternion);
      world.set(hd.point[0], hd.elevation, hd.point[1]);
      const mpp = metresPerPxAt(cam, world, h);
      g.scale.setScalar(mpp * (gk && handleKey(gk) === hd.key ? 1.4 : 1));
    }
    if (flat !== wasFlat.current) {
      // Dim (or restore) once per flip, not per frame: the handle plane is not editable at a flat angle.
      wasFlat.current = flat;
      for (const g of groups.current.values()) dim(g, flat);
    }
  });

  const register = (key: string, g: Group | null) => {
    if (g) {
      groups.current.set(key, g);
      // A handle that appears while the camera is already flat starts dimmed (the per-flip pass above ran before it existed).
      if (wasFlat.current) dim(g, true);
    } else groups.current.delete(key);
  };
  const onPress = (h: SourceHandle, e: ThreeEvent<PointerEvent>) => {
    controller.press(h, e as unknown as PressEvent);
  };

  const labelled = useMemo(() => {
    if (!room || dragging) return [];
    const points = handles.filter((h) => h.role === 'point');
    if (points.length > MAX_STATIC_LABELS) return [];
    const index = cachedWallIndex(room);
    return points.map((h) => ({ h, lines: labelLines(t, labelsFor(index, h.point)) }));
  }, [room, handles, dragging, t]);

  return (
    // `heightHandle` is the tag `handlePriority` reads: a handle wins the raycast over furniture and the ceiling in front of it.
    <group name="area-edit-handles-3d" userData={AREA_HANDLES_DATA}>
      {handles.map((h) => (
        <HandleDisc key={h.key} handle={h} onPress={onPress} register={register} />
      ))}
      {/* Perf ladder step 1 (spec §3): the static labels of non-dragged handles are skipped while a drag runs. */}
      {labelled.map(({ h, lines }) =>
        lines.length > 0 ? (
          <Html key={h.key} {...renderExclude('label')} position={[h.point[0], h.elevation, h.point[1]]} zIndexRange={Z_RANGE} pointerEvents="none" style={{ transform: 'translate(14px, -50%)' }}>
            <div className={LABEL} data-testid="area-handle-3d-label" aria-hidden>
              {lines.join('\n')}
            </div>
          </Html>
        ) : null,
      )}
      <DragPreview3D previewY={previewY} />
    </group>
  );
}

/** World y of the drag-preview outline: the zone session's own plane (`previewY`) when it has one, else the draft area's (8b). */
export function dragPreviewY(
  s: { draftRoom: PlanRoom | null; gesture: { kind: 'raised' | 'ceiling'; areaId: string } | null },
  previewY?: () => number | null,
): number {
  const own = previewY?.();
  if (own != null) return own + 0.01;
  const a = s.draftRoom && s.gesture ? areaOf(s.draftRoom, s.gesture.kind, s.gesture.areaId) : undefined;
  return s.draftRoom && s.gesture && a ? planeElevation(s.draftRoom, s.gesture.kind, a) + 0.01 : 0;
}

/**
 * Spec §3: the lightweight 3D preview. A single line-segment buffer MUTATED IN PLACE from a store subscription (no React render
 * per move): the candidate outline (holes too) and the wall-to-wall chords at the zone's plane, plus one HTML label with the
 * named distances, whose text is set directly. The extruded shell is not touched; it follows on release (the draft is
 * published through the store). Not-buildable-now is red and the label carries the reason text (the shape cue of the plan's dash).
 */
function DragPreview3D({ previewY }: { previewY?: () => number | null }) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const lineRef = useRef<LineSegments<BufferGeometry, LineBasicMaterial> | null>(null);
  const labelPos = useRef<Group | null>(null);
  const labelEl = useRef<HTMLDivElement | null>(null);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(PREVIEW_SEGMENTS * 2 * 3), 3));
    g.setDrawRange(0, 0);
    return g;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useEffect(() => {
    let y = 0;
    let key: string | null = null;
    const write = (view: DragView | null, gestureKind: 'raised' | 'ceiling' | null) => {
      const line = lineRef.current;
      const attr = geometry.getAttribute('position') as BufferAttribute;
      if (!view || !line) {
        geometry.setDrawRange(0, 0);
        if (labelEl.current) labelEl.current.style.display = 'none';
        return;
      }
      let n = 0;
      const seg = (a: readonly number[], b: readonly number[]) => {
        if (n >= PREVIEW_SEGMENTS) return;
        attr.setXYZ(n * 2, a[0]!, y, a[1]!);
        attr.setXYZ(n * 2 + 1, b[0]!, y, b[1]!);
        n++;
      };
      const ring = (pts: readonly (readonly number[])[]) => {
        for (let i = 0; i < pts.length; i++) seg(pts[i]!, pts[(i + 1) % pts.length]!);
      };
      if (view.preview.outline.length >= 3) ring(view.preview.outline);
      for (const h of view.preview.holes) ring(h);
      for (const c of view.preview.chords) if (c) seg(c[0], c[1]);
      attr.needsUpdate = true;
      geometry.setDrawRange(0, n * 2);
      geometry.computeBoundingSphere();
      line.material.color.set(view.ok ? BLUE : RED);
      if (labelPos.current) labelPos.current.position.set(view.point[0], y, view.point[1]);
      if (labelEl.current) {
        const text = dragLines(tRef.current, view, gestureKind).join('\n');
        labelEl.current.textContent = text;
        labelEl.current.style.display = text ? '' : 'none';
        labelEl.current.style.color = view.ok ? '' : '#fecaca';
      }
    };
    const off = useAreaEdit.subscribe((s, prev) => {
      if (s.gesture?.key !== key) {
        key = s.gesture?.key ?? null;
        y = dragPreviewY(s, previewY);
      }
      if (s.drag !== prev.drag || s.gesture !== prev.gesture) write(s.drag, s.gesture?.kind ?? null);
    });
    return () => {
      off();
      write(null, null);
    };
  }, [geometry, previewY]);

  return (
    <>
      <lineSegments ref={lineRef} geometry={geometry} frustumCulled={false} renderOrder={39} raycast={() => null} name="area-edit-preview-3d" {...renderExclude('line')}>
        <lineBasicMaterial color={BLUE} depthTest={false} depthWrite={false} transparent toneMapped={false} />
      </lineSegments>
      <group ref={labelPos} {...renderExclude('label')}>
        <Html {...renderExclude('label')} zIndexRange={Z_RANGE} pointerEvents="none" style={{ transform: 'translate(14px, -50%)' }}>
          <div ref={labelEl} className={LABEL} style={{ display: 'none' }} data-testid="area-drag-3d-label" aria-hidden />
        </Html>
      </group>
    </>
  );
}
