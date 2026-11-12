import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import type { PerspectiveCamera } from 'three';
import { itemDims, placedItemRotationY } from '@keyif/scene-engine';
import { dimsOf, useEditorStore } from '../editor.store';
import { runFade } from '../runs';
import { boxCenter, itemBox, type InspectBox, type Vec3, type ViewOffset } from './inspectCamera';
import { type OtherBox, occluderSet } from './inspectOcclusion';
import { inspectSubject } from './inspectRigPlan';
import { inspectFade, SHELL_FADE_PRIORITY } from './shellFade';

/**
 * The `useFrame` priority of the inspect controller: after the shell fade (`SHELL_FADE_PRIORITY`, which writes the wall alpha) and before
 * the items (0), which read `inspectFade.occluders` the same frame. Between the two, never above 0.
 */
export const INSPECT_CONTROLLER_PRIORITY = SHELL_FADE_PRIORITY + 0.25;

const NONE: ReadonlySet<string> = new Set();

/** The R2 view offset the camera currently renders with, or null. */
function viewOffsetOf(camera: PerspectiveCamera): ViewOffset | null {
  const view = camera.view;
  return view?.enabled ? { fullWidth: view.fullWidth, fullHeight: view.fullHeight, x: view.offsetX, y: view.offsetY, width: view.width, height: view.height } : null;
}

/**
 * INS-00 3.8: while inspecting, finds the items that hide the inspected one (R1, `occluderSet`) and publishes them in
 * `inspectFade.occluders`, where every item applies `min(wall/ceiling alpha, 0.15)` through `applyItemFade`. It renders nothing, runs
 * only when the camera, the canvas or the boxes changed, and writes the set only when it changes (so a material is only touched then).
 */
export function InspectController() {
  const { camera, size } = useThree();
  const inspect = useEditorStore((s) => s.inspect);
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const templates = useEditorStore((s) => s.templates);
  const subject = useMemo(
    () => (inspect && scene && room ? inspectSubject(scene, room, dimsOf(products), inspect, runFade(room, scene, templates)) : null),
    [inspect?.itemId, inspect?.compositionId, scene, room, products, templates], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const others = useMemo<OtherBox[]>(() => {
    if (!subject || !scene || !room) return [];
    const dims = dimsOf(products);
    const own = new Set(subject.itemIds);
    const boxes: OtherBox[] = [];
    for (const item of scene.items) {
      if (own.has(item.id)) continue;
      const itemSize = itemDims(item, dims);
      if (!itemSize) continue;
      boxes.push({ id: item.id, box: itemBox({ position: item.position, rotationY: placedItemRotationY(item, room.floorPolygon), size: itemSize }) });
    }
    return boxes;
  }, [subject, scene, room, products]);

  const last = useRef<{ key: string; set: ReadonlySet<string> }>({ key: '', set: NONE });
  const publish = (set: ReadonlySet<string>) => {
    last.current.set = set;
    inspectFade.occluders = set;
  };
  useEffect(() => {
    last.current.key = ''; // new boxes: recompute on the next frame
  }, [subject, others]);
  useEffect(
    () => () => {
      inspectFade.occluders = NONE;
    },
    [],
  );

  useFrame(() => {
    const cam = camera as PerspectiveCamera;
    if (!subject) {
      if (inspectFade.occluders !== NONE) publish(NONE);
      return;
    }
    const p = cam.position;
    const offset = viewOffsetOf(cam);
    const key = `${p.x},${p.y},${p.z}|${cam.fov}|${size.width}x${size.height}|${offset ? `${offset.x},${offset.y}` : ''}`;
    if (key === last.current.key) return; // the camera did not move
    last.current.key = key;
    const box: InspectBox = subject.box;
    const target: Vec3 = boxCenter(box);
    const next = occluderSet(last.current.set, box, others, {
      position: [p.x, p.y, p.z],
      target,
      fov: cam.fov,
      canvas: { width: size.width, height: size.height },
      offset,
    });
    if (next !== last.current.set || inspectFade.occluders !== next) publish(next);
  }, INSPECT_CONTROLLER_PRIORITY);

  return null;
}
