import { renderExclude } from '../render/renderTags';
import { useEffect } from 'react';
import { DoubleSide } from 'three';
import {
  ceilingHoleRadius,
  ceilingRecessHostAt,
  ceilingRingRadius,
  isCeilingRecessGuest,
  itemDims,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { dimsOf, useEditorStore } from '../editor.store';
import { HOVERED_OUTLINE_COLOR, SELECTED_OUTLINE_COLOR } from './ItemOutline';

/**
 * CV2-04g §5.1: while a recessed ceiling spot is dragged its hole is frozen shut and the spot is drawn uncut; this ring marks
 * where it would sit (the hole circle out to the trim ring) on the plane under the candidate position. Never stored, never
 * pickable; gone the moment the drag ends and the holes rebuild.
 */
export function CeilingHolePreview({ room, scene }: { room: RoomDocument; scene: SceneDocument }) {
  const dragging = useEditorStore((s) => s.dragging);
  const selectedId = useEditorStore((s) => s.selectedId);
  const products = useEditorStore((s) => s.products);
  const probe = useEditorStore((s) => s.ceilingDragProbe);
  const presenting = useEditorStore((s) => s.presenting);
  // Dev-server only (never in a build): the drag state, read by the Playwright editor spec.
  const state = !dragging ? null : probe?.refused ? 'refused' : 'ok';
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    if (state) document.documentElement.dataset.ceilingDrag = state;
    else delete document.documentElement.dataset.ceilingDrag;
    return () => void delete document.documentElement.dataset.ceilingDrag;
  }, [state]);
  // S1-02 §3: no hole preview in presentation mode.
  if (!dragging || presenting) return null;
  const item = scene.items.find((i) => i.id === selectedId);
  if (!item || item.anchor !== 'CEILING' || item.parentItemId !== undefined) return null;
  const dims = itemDims(item, dimsOf(products));
  if (!dims || !isCeilingRecessGuest(dims)) return null;
  // The candidate position of the pointer (the spot itself stops at the last legal place): hovered colour while legal, selected
  // (red) while the ceiling rules refuse it. The colour is the live cue on touch; the notice is shown once at the drop.
  const at = probe ?? { x: item.position.x, z: item.position.z, refused: false };
  const { planeY } = ceilingRecessHostAt(room, at.x, at.z);
  return (
    <mesh
      name="ceiling-hole-preview"
      {...renderExclude('hole-preview')}
      position={[at.x, planeY - 0.002, at.z]}
      rotation={[Math.PI / 2, 0, 0]}
      renderOrder={5}
      raycast={() => null}
    >
      <ringGeometry args={[ceilingHoleRadius(dims), ceilingRingRadius(dims), 48]} />
      <meshBasicMaterial
        color={at.refused ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
        transparent
        opacity={0.9}
        side={DoubleSide}
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}
