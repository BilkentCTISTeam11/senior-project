import { Edges } from '@react-three/drei';
import { type ThreeEvent, useThree } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { Raycaster } from 'three';
import { clampOpeningOffset, type WallSegment } from '@keyif/scene-engine';
import { type RoomOpening } from '@keyif/scene-schema';
import { type ResolvedOpeningFinish } from '../openings';
import { useEditorStore } from '../editor.store';
import { OpeningMesh } from './OpeningMesh';
import { alongWallPlane } from './wallDrag';

const DRAFT_OUTLINE_COLOR = '#10b981'; // emerald-500 — "placing", distinct from selection (red) and hover (yellow)

/**
 * A door/window that was just added and is not yet saved: draggable along its own wall, exactly
 * like a WALL-anchored item, but it never changes wall mid-placement. A solid invisible hit box
 * covers the whole frame footprint — the frame itself is mostly open glass/hollow, and clicking a
 * gap in it would miss the raycast entirely (learned the hard way with open-backed furniture).
 * Position/rotation come from the parent group in RoomShell; this component works purely in wall
 * coordinates (`wall`, `opening.offset`) and calls `moveOpeningDraft`, never touching the scene.
 */
export function DraggableOpening({
  opening,
  wall,
  finish,
  leaf = {},
}: {
  opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight'>;
  wall: WallSegment;
  finish: ResolvedOpeningFinish;
  /** 55-B: the draft door's swing and open state, as for a placed one. */
  leaf?: { swing?: string; open?: boolean };
}) {
  const { camera, gl } = useThree();
  const raycaster = useMemo(() => new Raycaster(), []);
  const dragging = useRef(false);
  const moveOpeningDraft = useEditorStore((s) => s.moveOpeningDraft);
  const setDragging = useEditorStore((s) => s.setDragging);

  const applyRay = (clientX: number, clientY: number) => {
    const rect = gl.domElement.getBoundingClientRect();
    const ndc = {
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1,
    };
    raycaster.setFromCamera(ndc as never, camera);
    const along = alongWallPlane(raycaster.ray, wall, 0);
    if (along === null) return;
    moveOpeningDraft(clampOpeningOffset(along, wall.length, opening.width));
  };

  const finish3 = (e: ThreeEvent<PointerEvent>) => {
    if (!dragging.current) return;
    dragging.current = false;
    setDragging(false);
    (e.target as Element).releasePointerCapture?.(e.pointerId);
  };

  return (
    <mesh
      // OpeningMesh's local origin sits on the wall plane (z = 0); the frame protrudes into the
      // room on the +z side only (see OpeningMesh's own D/F constants), so the hit box is offset
      // to cover it rather than straddling the wall itself.
      position={[0, 0, 0.06]}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => {
        if (useEditorStore.getState().surfacePick) return;
        if (useEditorStore.getState().readOnly || e.button !== 0) return;
        e.stopPropagation();
        dragging.current = true;
        setDragging(true);
        (e.target as Element).setPointerCapture?.(e.pointerId);
        applyRay(e.clientX, e.clientY);
      }}
      onPointerMove={(e: ThreeEvent<PointerEvent>) => {
        if (!dragging.current) return;
        if (!useEditorStore.getState().dragging) {
          dragging.current = false;
          return;
        }
        e.stopPropagation();
        applyRay(e.clientX, e.clientY);
      }}
      onPointerUp={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        if (dragging.current) applyRay(e.clientX, e.clientY);
        finish3(e);
      }}
      onPointerCancel={(e: ThreeEvent<PointerEvent>) => finish3(e)}
    >
      <boxGeometry args={[opening.width, opening.height, 0.12]} />
      <meshBasicMaterial visible={false} />
      <Edges
        color={DRAFT_OUTLINE_COLOR}
        lineWidth={2.5}
        renderOrder={20}
        depthTest={false}
        depthWrite={false}
        // See the same prop on ItemOutline (PlacedItemMesh.tsx): drei's Line material defaults to
        // opaque, so without this the fading wall it sits inside (transparent, drawn in the later
        // pass) paints right over it regardless of depthTest/renderOrder.
        transparent
      />
      <OpeningMesh opening={opening} finish={finish} {...leaf} />
    </mesh>
  );
}
