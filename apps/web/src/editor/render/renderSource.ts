import type { Camera, Object3D } from 'three';
import type { FrameLoopControl } from './renderSession';

/**
 * LV-8i-1d: how the render reads the live R3F canvas from outside the React tree. `RenderBridge` (inside the Canvas) registers a getter, the
 * same way `CaptureView` registers `captureImage`; `prepareRender` calls it at the moment Render is pressed. Types and a registry only: no
 * three.js runtime, no GPU.
 */
export interface RenderSource {
  /** The live R3F scene root (`state.scene`). Never modified: the hand-over clones it. */
  scene: Object3D;
  /** The live camera (`state.camera`); a perspective one inside the room is required. */
  camera: Camera;
  /** The canvas's CSS size, for the aspect of the picture. */
  size: { width: number; height: number };
  frameLoop: FrameLoopControl;
}

let current: (() => RenderSource) | null = null;

export function registerRenderSource(read: () => RenderSource): () => void {
  current = read;
  return () => {
    if (current === read) current = null;
  };
}

export const currentRenderSource = (): RenderSource | null => (current ? current() : null);
