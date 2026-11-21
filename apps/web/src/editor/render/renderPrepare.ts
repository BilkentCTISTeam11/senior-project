import { effectiveRoom, renderLighting, withDesignedOpenings } from '@keyif/scene-engine';
import type { PerspectiveCamera, Scene } from 'three';
import { useEditorStore } from '../editor.store';
import { fixtureDimsOf } from '../three/fixtureLights';
import { buildRenderScene, type RenderRefusal, type RenderSceneReport } from './buildRenderScene';
import { renderSize } from './exposure';
import { currentRenderWebFacts } from './renderWebFacts';
import { currentRenderSource, type RenderSource } from './renderSource';

/**
 * LV-8i-1d: Render pressed. Reads the editor exactly as the view draws it (`aiPreview ?? scene`, the store's room with the design layer
 * applied for the camera check), builds the physical light inventory and the hand-over scene. Pure reads: nothing in the editor changes.
 */
export type PrepareRefusal = RenderRefusal | 'NO_SOURCE' | 'NO_ROOM';

export interface Prepared {
  scene: Scene;
  camera: PerspectiveCamera;
  report: RenderSceneReport;
  width: number;
  height: number;
  frameLoop: RenderSource['frameLoop'];
  /** Frees the hand-over's cloned materials (the session calls it when it ends). */
  release(): void;
}

export type PrepareResult = ({ ok: true } & Prepared) | { ok: false; reason: PrepareRefusal };

export function prepareRender(longSide: number): PrepareResult {
  const state = useEditorStore.getState();
  const room = state.room;
  const docScene = state.aiPreview ?? state.scene;
  if (!room || !docScene) return { ok: false, reason: 'NO_ROOM' };
  const source = currentRenderSource();
  // The plan view has no 3D canvas: it is a camera-mode refusal like the other non-room views.
  if (state.cameraMode === 'FLOOR_PLAN') return { ok: false, reason: 'CAMERA_MODE' };
  if (!source) return { ok: false, reason: 'NO_SOURCE' };
  const { width, height } = renderSize(longSide, source.size.width / Math.max(1, source.size.height));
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
  return { ok: true, scene: built.scene, camera: built.camera, report: built.report, width, height, frameLoop: source.frameLoop, release: built.dispose };
}
