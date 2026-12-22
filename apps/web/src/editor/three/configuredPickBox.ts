import { useLayoutEffect, useMemo, useRef } from 'react';
import { BoxGeometry, type Group, type Intersection, Mesh, MeshBasicMaterial, type Ray, type Raycaster } from 'three';
import { type CarcassInput, type RecessCutout } from '@keyif/scene-engine';
import { renderTag } from '../render/renderTags';
import { filterRecessRaycast } from './recessMaterials';

/**
 * CV3-04c review 1: a module in a run hands its worktop zone to the run, whose parts take no pointer (m11). Without a
 * stand-in, a click on the worktop over a module whose carcass has no top there (the dishwasher door's only carcass
 * parts were its zones) would fall through to the floor on desktop. An invisible box over the module's envelope picks
 * it, filtered in a recess opening like the module's own triangles ('above', as the touch hit box).
 *
 * CV3-09s-6: the box is the whole envelope, so it is nearer than anything standing inside the module (a vase on a shelf).
 * `passThrough(ray)` true makes the box yield that ray, so the guest behind its face takes the pointer.
 */
export function useInRunPickBox(group: Group, input: CarcassInput, cutouts: readonly RecessCutout[], passThrough?: (ray: Ray) => boolean): Mesh | null {
  const { inRun, width, height, depth } = input;
  const passRef = useRef(passThrough);
  useLayoutEffect(() => {
    passRef.current = passThrough;
  }, [passThrough]);
  const box = useMemo(() => {
    if (!inRun) return null;
    // Never drawn (no draw call); its own material, since the item fade writes opacity on every material it finds.
    const mesh = new Mesh(new BoxGeometry(width, height, depth), new MeshBasicMaterial({ visible: false }));
    mesh.raycast = function (this: Mesh, raycaster: Raycaster, intersects: Intersection[]) {
      const start = intersects.length;
      Mesh.prototype.raycast.call(this, raycaster, intersects);
      if (intersects.length > start && passRef.current?.(raycaster.ray)) intersects.length = start;
    };
    mesh.name = 'cabinet-pick';
    mesh.userData.pickBox = true;
    Object.assign(mesh.userData, renderTag('exclude', {}, 'pick-box')); // LV-8i
    mesh.position.set(0, height / 2, 0);
    return mesh;
  }, [inRun, width, height, depth]);
  useLayoutEffect(() => {
    if (!box) return;
    group.add(box);
    return () => {
      group.remove(box);
    };
  }, [group, box]);
  const cutoutsRef = useRef(cutouts);
  useLayoutEffect(() => {
    cutoutsRef.current = cutouts;
  }, [cutouts]);
  const hasCutouts = cutouts.length > 0;
  useLayoutEffect(() => {
    if (!box || !hasCutouts) return;
    return filterRecessRaycast(box, () => cutoutsRef.current, 'above');
  }, [box, hasCutouts]);
  return box;
}
