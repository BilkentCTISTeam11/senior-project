/**
 * CV3-05a §6.1 (5) — the ghost of the Mutfak tool's plan: every planned module as a translucent box, merged into one
 * mesh per run kind (BASE, WALL), so the preview costs at most two draws (m8). It never takes a pointer.
 */
import { useEffect, useMemo } from 'react';
import { BoxGeometry, type BufferGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { sceneWithPlan } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { dimsOf, useEditorStore } from '../editor.store';

const noRaycast = () => undefined;

/** One merged geometry of the boxes of `items` (their configured size, derived pose). */
export function ghostGeometry(items: readonly PlacedItem[]): BufferGeometry | null {
  if (!items.length) return null;
  const parts = items.map((i) => {
    const c = i.config!;
    const box = new BoxGeometry(c.width, c.height, c.depth);
    const m = new Matrix4().compose(
      new Vector3(i.position.x, i.position.y + c.height / 2, i.position.z),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), i.rotationY),
      new Vector3(1, 1, 1),
    );
    box.applyMatrix4(m);
    return box;
  });
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

export function KitchenGhost() {
  const open = useEditorStore((s) => s.sheet === 'kitchen');
  const draft = useEditorStore((s) => s.kitchenDraft);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const ready = useEditorStore((s) => s.kitchenCatalog.status === 'ready');
  const previewKitchen = useEditorStore((s) => s.previewKitchen);
  const geometries = useMemo(() => {
    if (!open || !ready || !draft?.picks.length || !room || !scene) return null;
    const plan = previewKitchen(draft);
    if ('refused' in plan) return null;
    const next = sceneWithPlan(room, scene, plan.runs, plan.members, templates, dimsOf(products));
    const planned = new Set(plan.members.map((m) => m.id));
    const kind = new Map(plan.runs.map((r) => [r.id, r.kind] as const));
    const items = next.items.filter((i) => planned.has(i.id) && i.config);
    return {
      BASE: ghostGeometry(items.filter((i) => kind.get(i.runId!) === 'BASE')),
      WALL: ghostGeometry(items.filter((i) => kind.get(i.runId!) === 'WALL')),
    };
  }, [open, ready, draft, room, scene, templates, products, previewKitchen]);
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
