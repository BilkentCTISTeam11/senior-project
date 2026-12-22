import { type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Sphere, Vector3 } from 'three';
import { resolveExterior, roomBounds, sunAngles, sunHandleRadius } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { isMultiTouchGesture } from './touchGesture';
import { renderTag } from '../render/renderTags';
import { keyDirection } from './displayRig';

/**
 * A visual, direct-manipulation counterpart to the accessible compass dial. It has no semantic
 * role itself: pointer input only, excluded from ordinary scene picking and measurements.
 */
// LV-8i: the sun handle is an editor helper: out of the render scene.
const SUN_HANDLE_DATA = renderTag('exclude', { editorInteraction: 'handle' }, 'sun-handle');

export function SunHandle({ room, scene }: { room: RoomDocument; scene: SceneDocument }) {
  // S1-02 §3: not in presentation mode.
  const presenting = useEditorStore((s) => s.presenting);
  const setExteriorLight = useEditorStore((s) => s.setExteriorLight);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredHandle = useEditorStore((s) => s.setHoveredHandle);
  const bounds = useMemo(() => roomBounds(room), [room]);
  const exterior = useMemo(() => resolveExterior(scene.lighting), [scene.lighting]);
  const isMoon = exterior.mode === 'MOON';
  const [hovered, setHovered] = useState(false);
  const [dragging, setHandleDragging] = useState(false);
  const drag = useRef<{
    pointerId: number;
    target: Element;
    last: { azimuth: number; elevation: number };
  } | null>(null);
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const radius = sunHandleRadius(span);
  const center = useMemo(() => new Vector3(bounds.cx, bounds.height / 2, bounds.cz), [bounds]);
  // S1-03a: drawn where the display key comes from (elevation clamped to 40…60°), so a drag outside that band does not look like it
  // does nothing; the stored exterior keeps the real angles.
  const direction = useMemo(() => new Vector3(...keyDirection(exterior)), [exterior]);
  const handlePosition = useMemo(
    () => center.clone().addScaledVector(direction, radius),
    [center, direction, radius],
  );
  const size = Math.max(0.16, Math.min(0.32, radius * 0.055));

  const anglesAt = (event: ThreeEvent<PointerEvent>) => {
    const point = event.ray.intersectSphere(new Sphere(center, radius), new Vector3());
    // A grazing ray has no sphere hit. Its closest point still gives a smooth direction around the
    // sphere rather than dropping the drag when the cursor leaves the visible globe.
    const closest = point ?? event.ray.closestPointToPoint(center, new Vector3());
    const vector = closest.sub(center);
    if (vector.lengthSq() < 1e-8) vector.copy(event.ray.direction);
    vector.normalize();
    return sunAngles([vector.x, vector.y, vector.z]);
  };

  const update = (event: ThreeEvent<PointerEvent>, transient: boolean) => {
    const angles = anglesAt(event);
    drag.current = drag.current ? { ...drag.current, last: angles } : null;
    setExteriorLight(angles, { transient });
  };

  // Task 65 (B3, B5): a second finger cancels the drag through the store (the sun goes back to where it was, no undo entry);
  // the handle lets go of the pointer and stops following it.
  useEffect(
    () =>
      useEditorStore.subscribe((store) => {
        const current = drag.current;
        if (!current || (store.dragging && store.dragPointerId === current.pointerId)) return;
        drag.current = null;
        current.target.releasePointerCapture?.(current.pointerId);
        setHandleDragging(false);
        setHovered(false);
        setHoveredHandle(null);
      }),
    [setHoveredHandle],
  );

  const finish = (event: ThreeEvent<PointerEvent>) => {
    if (!drag.current || event.pointerId !== drag.current.pointerId) return;
    event.stopPropagation();
    const last = anglesAt(event);
    drag.current = { ...drag.current, last };
    setExteriorLight(last); // settles the transient drag and records exactly one undo entry
    (event.target as Element).releasePointerCapture?.(event.pointerId);
    drag.current = null;
    setHandleDragging(false);
    // Pre-existing gap: this never balanced the setDragging(true) below, so the camera stayed
    // unable to orbit (and the cursor stuck at "grabbing") until an unrelated item drag reset it.
    setDragging(false);
    setHovered(false);
    setHoveredHandle(null);
  };

  if (presenting) return null;
  return (
    <group userData={SUN_HANDLE_DATA}>
      <group position={handlePosition.toArray()}>
        <mesh
          castShadow={false}
          receiveShadow={false}
          renderOrder={22}
          onPointerDown={(event) => {
            if (useEditorStore.getState().surfacePick) return;
            event.stopPropagation();
            if (useEditorStore.getState().readOnly || useEditorStore.getState().inspect || event.button !== 0) return;
            // A second finger (a pinch) never grabs the handle.
            if (event.pointerType === 'touch' && isMultiTouchGesture()) return;
            const last = anglesAt(event);
            drag.current = { pointerId: event.pointerId, target: event.target as Element, last };
            (event.target as Element).setPointerCapture?.(event.pointerId);
            setHandleDragging(true);
            setDragging(true, event.pointerId);
            setExteriorLight(last, { transient: true });
          }}
          onPointerMove={(event) => {
            if (!drag.current || event.pointerId !== drag.current.pointerId) return;
            event.stopPropagation();
            update(event, true);
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
          onLostPointerCapture={finish}
          onPointerOver={(event) => {
            event.stopPropagation();
            setHovered(true);
            setHoveredHandle('sun');
          }}
          onPointerOut={() => {
            if (drag.current) return;
            setHovered(false);
            if (useEditorStore.getState().hoveredHandle === 'sun') setHoveredHandle(null);
          }}
        >
          <sphereGeometry args={[hovered || dragging ? size * 1.3 : size, 20, 16]} />
          <meshBasicMaterial color={isMoon ? '#cbd5e1' : '#fbbf24'} depthTest={false} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}
