/**
 * CV3-05a §6.1 (5) — the ghost of the Mutfak tool's plan: every planned module as a translucent box, merged into one
 * mesh per run kind (BASE, WALL), so the preview costs at most two draws (m8). It never takes a pointer. The plan is
 * the sheet's own (`selectKitchenPreview`), frozen while dragging.
 */
import { useEffect, useMemo } from 'react';
import { BoxGeometry, type BufferGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { selectKitchenPreview } from '../kitchenPreview';
import { selectStoragePreview } from '../storagePreview';

const noRaycast = () => undefined;

/** One merged geometry of the boxes of `items` (their configured size, derived pose). */
export function ghostGeometry(items: readonly PlacedItem[]): BufferGeometry | null {
  if (!items.length) return null;
  const parts = items.map((i) => {
    const c = i.config!;
    const box = new BoxGeometry(c.width, c.height, c.depth);
    box.applyMatrix4(
      new Matrix4().compose(
        new Vector3(i.position.x, i.position.y + c.height / 2, i.position.z),
        new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), i.rotationY),
        new Vector3(1, 1, 1),
      ),
    );
    return box;
  });
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

export function KitchenGhost() {
  const open = useEditorStore((s) => s.sheet === 'kitchen');
  const kitchenPreview = useEditorStore(selectKitchenPreview);
  // CV3-09h: the storage tool shares the ghost (its draft and the kitchen's are never both set).
  const storagePreview = useEditorStore(selectStoragePreview);
  const preview = storagePreview ?? kitchenPreview;
  const geometries = useMemo(
    () => (open && preview ? { BASE: ghostGeometry(preview.items.BASE), WALL: ghostGeometry(preview.items.WALL) } : null),
    [open, preview],
  );
  useEffect(
    () => () => {
      geometries?.BASE?.dispose();
      geometries?.WALL?.dispose();
    },
    [geometries],
  );
  if (!geometries) return null;
  return (
    <group name="kitchen-ghost">
      {(['BASE', 'WALL'] as const).map((k) =>
        geometries[k] ? (
          <mesh key={k} name={`kitchen-ghost-${k}`} geometry={geometries[k]!} raycast={noRaycast} renderOrder={2}>
            <meshStandardMaterial color={k === 'BASE' ? '#10b981' : '#34d399'} transparent opacity={0.35} depthWrite={false} />
          </mesh>
        ) : null,
      )}
    </group>
  );
}
