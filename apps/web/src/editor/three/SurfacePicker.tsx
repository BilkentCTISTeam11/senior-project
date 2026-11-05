import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { effectiveProduct } from '@keyif/scene-engine';
import { Raycaster, Vector2 } from 'three';
import { PlacedItemMesh } from './PlacedItemMesh';
import { useEditorStore } from '../editor.store';
import { surfacePointerHandlers } from './surfacePointer';

/** Pointerup selects a preview. Orbit/pinch pass through; the banner confirms placement. */
export function SurfacePicker() {
  const { camera, gl, invalidate } = useThree();
  const pick = useEditorStore((s) => s.surfacePick);
  // Selected raw (a stable reference for the store), then sized for this guest.
  const raw = useEditorStore((s) => pick && s.products[pick.guest.productId]);
  const product = pick ? effectiveProduct(pick.guest, raw) : raw;
  useEffect(() => {
    const canvas = gl.domElement,
      ray = new Raycaster();
    const handlers = surfacePointerHandlers(
      () => !!useEditorStore.getState().surfacePick,
      (event, options) => {
        const rect = canvas.getBoundingClientRect();
        ray.setFromCamera(
          new Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            (-(event.clientY - rect.top) / rect.height) * 2 + 1,
          ),
          camera,
        );
        useEditorStore.getState().previewSurface(ray.ray.origin, ray.ray.direction, options);
        invalidate();
      },
    );
    canvas.addEventListener('click', handlers.click, true);
    canvas.addEventListener('pointerdown', handlers.start, true);
    canvas.addEventListener('pointermove', handlers.move, true);
    canvas.addEventListener('pointerup', handlers.end, true);
    canvas.addEventListener('pointercancel', handlers.cancel, true);
    return () => {
      canvas.removeEventListener('click', handlers.click, true);
      canvas.removeEventListener('pointerdown', handlers.start, true);
      canvas.removeEventListener('pointermove', handlers.move, true);
      canvas.removeEventListener('pointerup', handlers.end, true);
      canvas.removeEventListener('pointercancel', handlers.cancel, true);
    };
  }, [camera, gl, invalidate]);
  if (!pick?.preview || !product) return null;
  return (
    <PlacedItemMesh
      item={pick.preview}
      product={product}
      selected
      blocked={!!pick.reason}
      warned={false}
      editable={false}
    />
  );
}
