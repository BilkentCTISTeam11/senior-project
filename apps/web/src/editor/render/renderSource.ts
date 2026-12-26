import type { Camera, Object3D } from 'three';
import type { FrameLoopControl } from './renderSession';

/** Where a camera stands that no store holds: the walkthrough's and the 2D top view's (PRO-V1-7b). */
export interface LiveView {
  /** The top view has another kind of camera, and so a canvas of its own. */
  ortho: boolean;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  zoom: number;
  /** What the controls turn around; null for the walkthrough's. */
  target: [number, number, number] | null;
}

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
  view?: {
    read(): LiveView;
    /** Puts the camera there. True when it stood there already; false also while another view's canvas or controls are still in place. */
    write(view: LiveView): boolean;
  };
}

let current: (() => RenderSource) | null = null;

export function registerRenderSource(read: () => RenderSource): () => void {
  current = read;
  return () => {
    if (current === read) current = null;
  };
}

export const currentRenderSource = (): RenderSource | null => (current ? current() : null);
