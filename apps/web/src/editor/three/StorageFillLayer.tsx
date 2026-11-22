import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { Vector3, type Object3D } from 'three';
import { deviceTier } from '../../lib/device';
import { applyFillSceneCap, FILL_SCENE_CAP, type StorageFill } from './storageFillState';

/**
 * CV3-09 §7.5 — the fill of one storage item inside `StorageItemMesh`: the `StorageFill` group (at most two `InstancedMesh`), kept
 * out of the closed/open swap so it persists across representations, and registered for the scene cap. The cap is evaluated when
 * the camera settles (the orbit controls' `end`), when an item mounts or goes, and when an item's shown fill changes (an item opens
 * or closes), never per frame: the nearest items to the camera target keep their fill, the farther ones drop it.
 */
interface Registered {
  fill: StorageFill;
  object: Object3D;
}
const registry = new Set<Registered>();
const target = new Vector3();
const here = new Vector3();

export function evaluateFillCap(focus: Vector3): void {
  const cap = deviceTier() === 'touch' ? FILL_SCENE_CAP.phone : FILL_SCENE_CAP.desktop;
  applyFillSceneCap(
    [...registry].map((r) => ({
      distance: r.object.getWorldPosition(here).distanceToSquared(focus),
      wanted: r.fill.wanted,
      setEnabled: (on: boolean) => r.fill.setEnabled(on),
    })),
    cap,
  );
}

let lastFocus: Vector3 | null = null;
/** An item's shown fill changed: re-evaluate against the last known camera target. */
export const requestFillCap = (): void => {
  if (lastFocus) evaluateFillCap(lastFocus);
};

export function StorageFillLayer({ fill }: { fill: StorageFill }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target?: Vector3; addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void } | null;
  useEffect(() => {
    const entry: Registered = { fill, object: fill.group };
    registry.add(entry);
    const settle = () => {
      target.copy(controls?.target ?? camera.position);
      lastFocus = target;
      evaluateFillCap(target);
    };
    settle();
    controls?.addEventListener?.('end', settle);
    return () => {
      controls?.removeEventListener?.('end', settle);
      registry.delete(entry);
      if (lastFocus) evaluateFillCap(lastFocus);
    };
  }, [fill, controls, camera]);
  return <primitive object={fill.group} />;
}
