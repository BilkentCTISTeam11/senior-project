import type { Camera, Raycaster, WebGLRenderer } from 'three';

/** Rebuild from client coordinates: captured R3F events can carry a stale ray. */
export function pointerRay(
  event: Pick<PointerEvent, 'clientX' | 'clientY'>,
  gl: Pick<WebGLRenderer, 'domElement'>,
  camera: Camera,
  raycaster: Raycaster,
) {
  const rect = gl.domElement.getBoundingClientRect();
  const ndc = {
    x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
    y: -((event.clientY - rect.top) / rect.height) * 2 + 1,
  };
  raycaster.setFromCamera(ndc as never, camera);
  return raycaster.ray;
}
