import { type Material, type Object3D, PMREMGenerator, type Texture, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * One prefiltered RoomEnvironment per renderer (the Canvas is re-mounted on a camera mode change, so a renderer does not live as long
 * as the page). It is only ever put on a metal's own `envMap`, never on `scene.environment`, which would light every PBR material.
 */
const environments = new WeakMap<WebGLRenderer, WebGLRenderTarget>();

/** three's RoomEnvironment (MIT, built in-process, no download), prefiltered on first use and cached for this renderer. */
export function editorEnvironment(gl: WebGLRenderer): Texture {
  let target = environments.get(gl);
  if (!target) {
    const pmrem = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    target = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    environments.set(gl, target);
  }
  return target.texture;
}

/** S7-07b: this renderer's environment if it was built, without building it (the probe binder's identity test). */
export function peekEditorEnvironment(gl: WebGLRenderer): Texture | undefined {
  return environments.get(gl)?.texture;
}

/** Disposes this renderer's environment and forgets it, so the next `editorEnvironment` builds a fresh one. */
export function disposeEditorEnvironment(gl: WebGLRenderer): void {
  environments.get(gl)?.dispose();
  environments.delete(gl);
}

/**
 * After a WebGL context restore the old PMREM target is empty: build a new one and hand it to every material of `root` that held the
 * old texture. Only the `envMap` uniform changes, so no shader is recompiled.
 */
export function rebuildEditorEnvironment(gl: WebGLRenderer, root: Object3D): void {
  const previous = environments.get(gl)?.texture;
  disposeEditorEnvironment(gl);
  if (!previous) return;
  const next = editorEnvironment(gl);
  root.traverse((object) => {
    const material = (object as { material?: Material | Material[] }).material;
    for (const entry of Array.isArray(material) ? material : material ? [material] : []) {
      const standard = entry as { envMap?: Texture | null };
      if (standard.envMap === previous) standard.envMap = next;
    }
  });
}
