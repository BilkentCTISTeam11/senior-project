import { effectiveRoom, renderLighting, withDesignedOpenings } from '@keyif/scene-engine';
import type { PerspectiveCamera, Scene } from 'three';
import { useEditorStore } from '../editor.store';
import { fixtureDimsOf } from '../three/fixtureLights';
import { buildRenderScene, type RenderRefusal, type RenderSceneReport } from './buildRenderScene';
import { type RenderSizeRequest, renderSizeFor } from './renderChoices';
import { currentRenderWebFacts } from './renderWebFacts';
import { currentRenderSource, type RenderSource } from './renderSource';

/**
 * LV-8i-1d: Render pressed. Reads the editor exactly as the view draws it (`aiPreview ?? scene`, the store's room with the design layer
 * applied for the camera check), builds the physical light inventory and the hand-over scene. Pure reads: nothing in the editor changes.
 */
export type PrepareRefusal = RenderRefusal | 'NO_SOURCE' | 'NO_ROOM' | 'TOO_LARGE';

/**
 * S1-04: the size (by the long side, or by the width for the shot size) and, for a saved camera, its saved aspect. Without an aspect
 * the live canvas's is used. The render camera is its own clone with this aspect (`buildRenderScene`), so the canvas is not resized:
 * the vertical framing is exact, the horizontal is what was framed when the camera was saved.
 */
export type RenderPrepareRequest = RenderSizeRequest & { aspect?: number };

export interface Prepared {
  scene: Scene;
  camera: PerspectiveCamera;
  report: RenderSceneReport;
  width: number;
  height: number;
  frameLoop: RenderSource['frameLoop'];
  /**
   * S7-07c (architect S7): the scene's daylight mode is MOON (`renderLighting(...).daylight.mode`, i.e. the lighting sheet's
   * exterior), so the night law applies. Not the bake view's day / night toggle: the baked snapshot follows that toggle instead.
   */
  night: boolean;
  /** Frees the hand-over's cloned materials (the session calls it when it ends). */
  release(): void;
}

export type PrepareResult = ({ ok: true } & Prepared) | { ok: false; reason: PrepareRefusal };

export function prepareRender(request: RenderPrepareRequest): PrepareResult {
  const state = useEditorStore.getState();
  const room = state.room;
  const docScene = state.aiPreview ?? state.scene;
  if (!room || !docScene) return { ok: false, reason: 'NO_ROOM' };
  const source = currentRenderSource();
  // The plan view has no 3D canvas: it is a camera-mode refusal like the other non-room views.
  if (state.cameraMode === 'FLOOR_PLAN') return { ok: false, reason: 'CAMERA_MODE' };
  if (!source) return { ok: false, reason: 'NO_SOURCE' };
  const aspect = request.aspect !== undefined && request.aspect > 0 ? request.aspect : source.size.width / Math.max(1, source.size.height);
  const size = renderSizeFor(request, aspect);
  if (!size.ok) return { ok: false, reason: size.reason };
  const { width, height } = size;
  // LV-8f-4: the web facts (window fills, fitted ids) read the EFFECTIVE room so a designed wall opening lights the render like the live view.
  const designed = effectiveRoom(room, docScene);
  const webFacts = currentRenderWebFacts(withDesignedOpenings(room, designed), docScene, state.products);
  const lighting = renderLighting({ room, scene: docScene, fixtures: fixtureDimsOf(state.products), webFacts });
  const built = buildRenderScene(source.scene, {
    camera: source.camera,
    cameraMode: state.cameraMode,
    aspect: width / height,
    room: designed,
    lighting,
    webFacts,
  });
  if (!built.ok) return { ok: false, reason: built.reason };
  return {
    ok: true,
    scene: built.scene,
    camera: built.camera,
    report: built.report,
    width,
    height,
    frameLoop: source.frameLoop,
    night: lighting.daylight.mode === 'MOON',
    release: built.dispose,
  };
}
