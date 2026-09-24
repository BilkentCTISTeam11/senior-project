import { type ThreeEvent } from '@react-three/fiber';
import { useMemo, useRef, useState } from 'react';
import { Quaternion, Sphere, Vector3 } from 'three';
import { resolveExterior, roomBounds, sunAngles } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';

/**
 * A visual, direct-manipulation counterpart to the accessible compass dial. It has no semantic
 * role itself: pointer input only, excluded from ordinary scene picking and measurements.
 */
export function SunHandle({ room, scene }: { room: RoomDocument; scene: SceneDocument }) {
  const setExteriorLight = useEditorStore((s) => s.setExteriorLight);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredHandle = useEditorStore((s) => s.setHoveredHandle);
  const bounds = useMemo(() => roomBounds(room), [room]);
  const exterior = useMemo(() => resolveExterior(scene.lighting), [scene.lighting]);
  const isMoon = exterior.mode === 'MOON';
  const [hovered, setHovered] = useState(false);
  const [dragging, setHandleDragging] = useState(false);
  const drag = useRef<{ pointerId: number; last: { azimuth: number; elevation: number } } | null>(
    null,
  );
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  // Close enough that the default orbit / dollhouse framing shows it; a wider sphere put the sun
  // above the top edge of the screen at every azimuth.
  const radius = Math.max(0.6 * span, 2.6);
  const center = useMemo(() => new Vector3(bounds.cx, bounds.height / 2, bounds.cz), [bounds]);
  const direction = useMemo(() => new Vector3(...exterior.direction), [exterior.direction]);
  const handlePosition = useMemo(
    () => center.clone().addScaledVector(direction, radius),
    [center, direction, radius],
  );
  const size = Math.max(0.16, Math.min(0.32, radius * 0.055));
  const linePosition = useMemo(
    () => center.clone().add(handlePosition).multiplyScalar(0.5),
    [center, handlePosition],
  );
  const lineRotation = useMemo(
    () => new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), direction),
    [direction],
  );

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

  return (
    <group>
      <mesh
        position={linePosition.toArray()}
        quaternion={lineRotation}
        raycast={() => null}
        renderOrder={20}
      >
        <cylinderGeometry args={[0.01, 0.01, radius, 8]} />
        <meshBasicMaterial
          color={isMoon ? '#94a3b8' : '#d97706'}
          transparent
          opacity={0.8}
          depthTest={false}
        />
      </mesh>
      <group position={handlePosition.toArray()}>
        {/* A moon has no visible ray beams — only the sun's own light rays this far away. */}
        {!isMoon &&
          [0, 1, 2, 3].map((ray) => (
            <mesh
              key={ray}
              position={[
                ray === 1 ? size * 2.25 : ray === 3 ? -size * 2.25 : 0,
                ray === 0 ? size * 2.25 : ray === 2 ? -size * 2.25 : 0,
                0,
              ]}
              raycast={() => null}
              renderOrder={21}
            >
              <boxGeometry
                args={[
                  ray % 2 ? size * 0.9 : size * 0.22,
                  ray % 2 ? size * 0.22 : size * 0.9,
                  size * 0.12,
                ]}
              />
              <meshBasicMaterial color="#b45309" depthTest={false} />
            </mesh>
          ))}
        <mesh
          castShadow={false}
          receiveShadow={false}
          renderOrder={22}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (event.button !== 0) return;
            const last = anglesAt(event);
            drag.current = { pointerId: event.pointerId, last };
            (event.target as Element).setPointerCapture?.(event.pointerId);
            setHandleDragging(true);
            setDragging(true);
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
          <meshBasicMaterial color={isMoon ? '#cbd5e1' : '#fbbf24'} depthTest={false} />
        </mesh>
      </group>
    </group>
  );
}
