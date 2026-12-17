import { useBakeStore } from '../bake/bake.store';
import type { PerspectiveCamera, Scene } from 'three';
import { useEditorStore } from '../editor.store';
import { lightingInputs } from './lightingInputs';
import { buildRenderScene, type RenderRefusal, type RenderSceneReport } from './buildRenderScene';
import { type ParsedIesProfile } from './iesTexture';
import { disposeIesMaps, resolveIesMapsForLights } from './iesResolve';
import { type RenderSizeRequest, renderSizeFor } from './renderChoices';
import { currentRenderSource, type RenderSource } from './renderSource';

/**
 * LV-8i-1d: Render pressed. Reads the editor exactly as the view draws it (`aiPreview ?? scene`, the store's room with the design layer
 * applied for the camera check), builds the physical light inventory and the hand-over scene. Pure reads: nothing in the editor changes.
 */
export type PrepareRefusal = RenderRefusal | 'NO_SOURCE' | 'NO_ROOM' | 'TOO_LARGE' | 'SCENE_CHANGED';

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
   * LV-10: use the current view's daylight mode, as for a baked snapshot.
   */
  night: boolean;
  skyOnly?: boolean;
  /** Frees the hand-over's cloned materials (the session calls it when it ends). */
  release(): void;
}

export type PrepareResult = ({ ok: true } & Prepared) | { ok: false; reason: PrepareRefusal };

/** LV-9 1c: the IES maps for the lights about to render (the network part); tests replace it. */
export type IesResolver = (lights: Parameters<typeof resolveIesMapsForLights>[0]) => Promise<Map<string, ParsedIesProfile>>;

function inventory() {
  const state = useEditorStore.getState();
  const room = state.room;
  const docScene = state.aiPreview ?? state.scene;
  if (!room || !docScene) return null;
  const { designed, webFacts, at } = lightingInputs(room, docScene, state.products);
  const lighting = at(useBakeStore.getState().viewMode);
  return { state, designed, webFacts, lighting };
}

/**
 * LV-9 1c: async because a light with an IES profile (catalogue or custom) gets its photometric map first, as the bake does
 * (`resolveIesMapsForLights`, bounded by `IES_RESOLVE_TIMEOUT_MS`; a light without one keeps its analytic cone). The editor is read
 * again after the wait, so a change during the lookup prompts a fresh render.
 */
export async function prepareRender(request: RenderPrepareRequest, resolveIes: IesResolver = (lights) => resolveIesMapsForLights(lights)): Promise<PrepareResult> {
  const first = inventory();
  if (!first) return { ok: false, reason: 'NO_ROOM' };
  if (first.state.cameraMode === 'FLOOR_PLAN') return { ok: false, reason: 'CAMERA_MODE' };
  const firstSource = currentRenderSource();
  if (!firstSource) return { ok: false, reason: 'NO_SOURCE' };
  const ies = await resolveIes(first.lighting.lights).catch(() => new Map<string, ParsedIesProfile>());
  const fail = (reason: PrepareRefusal): PrepareResult => {
    disposeIesMaps(ies);
    return { ok: false, reason };
  };
  const now = inventory();
  if (!now) return fail('NO_ROOM');
  const { state, designed, webFacts, lighting } = now;
  const source = currentRenderSource();
  // The plan view has no 3D canvas: it is a camera-mode refusal like the other non-room views.
  if (state.cameraMode === 'FLOOR_PLAN') return fail('CAMERA_MODE');
  if (!source) return fail('NO_SOURCE');
  // Never combine maps fetched for an old aim, profile or product with newly edited geometry.
  if (source.scene !== firstSource.scene || state.room !== first.state.room ||
      (state.aiPreview ?? state.scene) !== (first.state.aiPreview ?? first.state.scene) ||
      JSON.stringify(lighting) !== JSON.stringify(first.lighting)) return fail('SCENE_CHANGED');
  const aspect = request.aspect !== undefined && request.aspect > 0 ? request.aspect : source.size.width / Math.max(1, source.size.height);
  const size = renderSizeFor(request, aspect);
  if (!size.ok) return fail(size.reason);
  const { width, height } = size;
  let built: ReturnType<typeof buildRenderScene>;
  try {
    built = buildRenderScene(source.scene, {
      camera: source.camera,
      cameraMode: state.cameraMode,
      aspect: width / height,
      room: designed,
      lighting,
      webFacts,
      iesByLightId: ies,
    });
  } catch (err) {
    disposeIesMaps(ies);
    throw err;
  }
  if (!built.ok) return fail(built.reason);
  return {
    ok: true,
    scene: built.scene,
    camera: built.camera,
    report: built.report,
    width,
    height,
    frameLoop: source.frameLoop,
    night: lighting.daylight.mode === 'MOON',
    skyOnly: built.report.ledEmitters === 0 && lighting.lights.every((light) => !(light.lumens > 0)),
    release() {
      built.dispose();
      disposeIesMaps(ies);
    },
  };
}
