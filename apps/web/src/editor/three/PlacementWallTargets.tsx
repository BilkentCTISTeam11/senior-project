import { effectiveRoom, geometricSize, wallsOf } from '@keyif/scene-engine';
import { Line } from '@react-three/drei';
import { type ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { type Group } from 'three';
import { eligibleMountWalls, useEditorStore } from '../editor.store';
import { HOVERED_OUTLINE_COLOR, SELECTED_OUTLINE_COLOR } from './ItemOutline';

/** Metres in front of the wall face, clear of the wall and its door frames. */
const LIFT = 0.03;
/** Pointer travel (px) above which a press was a camera turn, not a tap. */
const TAP_SLOP = 6;

/**
 * CV2-12c-2: the walls of a placement pick. Eligible walls get the host-pick colours (candidate, and the active one);
 * every wall answers the pointer, so another one can say why. The planes are front-side only, so one seen from behind is
 * neither drawn nor raycast (hiding its group alone would not stop a raycast); the active one still shows its outline.
 */
export function PlacementWallTargets() {
  const pick = useEditorStore((s) => s.placementPick);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const { gl, invalidate } = useThree();
  const effective = useMemo(() => (room && scene ? effectiveRoom(room, scene) : null), [room, scene]);
  const eligible = useMemo(
    () => new Set(effective && pick ? eligibleMountWalls(effective, geometricSize(pick.product)) : []),
    [effective, pick],
  );
  const picking = pick !== null;
  useEffect(() => invalidate(), [pick, invalidate]);
  // Only when the pick ends: a hover changes `pick` and must keep its cursor.
  useEffect(() => {
    if (!picking) return;
    return () => {
      gl.domElement.style.cursor = 'auto';
    };
  }, [picking, gl]);
  // A wall seen from behind is faded: its marking would only cross the room.
  const markers = useRef(new Map<number, Group>());
  useFrame(({ camera }) => {
    if (!pick || !effective) return;
    for (const wall of wallsOf(effective.floorPolygon)) {
      const marker = markers.current.get(wall.index);
      if (!marker) continue;
      const [nx, nz] = wall.inwardNormal;
      marker.visible =
        pick.active === wall.index || (camera.position.x - wall.start[0]) * nx + (camera.position.z - wall.start[1]) * nz > 0;
    }
  });
  if (!pick || !effective) return null;
  const height = effective.ceilingHeight;
  return (
    <>
      {wallsOf(effective.floorPolygon).map((wall) => {
        const ok = eligible.has(wall.index);
        const active = ok && pick.active === wall.index;
        const color = active ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR;
        const half = wall.length / 2;
        const [nx, nz] = wall.inwardNormal;
        const hover = (event: ThreeEvent<PointerEvent>) => {
          event.stopPropagation();
          gl.domElement.style.cursor = ok ? 'pointer' : 'not-allowed';
          useEditorStore.getState().hoverPlacementWall(wall.index);
        };
        return (
          <group
            key={wall.index}
            ref={(group) => {
              if (group) markers.current.set(wall.index, group);
              else markers.current.delete(wall.index);
            }}
            position={[wall.start[0] + wall.dir[0] * half + nx * LIFT, height / 2, wall.start[1] + wall.dir[1] * half + nz * LIFT]}
            rotation={[0, Math.atan2(nx, nz), 0]}
          >
            <mesh
              name={`placement-wall-${wall.index}`}
              onPointerOver={hover}
              onPointerOut={() => {
                gl.domElement.style.cursor = 'auto';
                useEditorStore.getState().leavePlacementWall();
              }}
              onClick={(event) => {
                event.stopPropagation();
                if (event.delta > TAP_SLOP) return;
                useEditorStore.getState().placeOnPickedWall(wall.index, { x: event.point.x, z: event.point.z });
              }}
            >
              <planeGeometry args={[wall.length, height]} />
              <meshBasicMaterial color={color} transparent opacity={ok ? (active ? 0.24 : 0.12) : 0} depthWrite={false} />
            </mesh>
            {ok && (
              <Line
                points={[[-half + 0.02, -height / 2 + 0.02, 0], [half - 0.02, -height / 2 + 0.02, 0], [half - 0.02, height / 2 - 0.02, 0], [-half + 0.02, height / 2 - 0.02, 0], [-half + 0.02, -height / 2 + 0.02, 0]]}
                color={color}
                lineWidth={active ? 4 : 2}
                raycast={() => null}
              />
            )}
          </group>
        );
      })}
    </>
  );
}
