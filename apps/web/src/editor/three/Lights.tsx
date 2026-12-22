import { useFrame } from '@react-three/fiber';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type DirectionalLight } from 'three';
import { exteriorLight, lightBudget, polygonArea, resolveExterior, type DeviceTier, type RenderLight } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deviceTier } from '../../lib/device';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from '../bake/bake.store';
import { lightingAtTime } from '../lightingTime';
import { LightingContext } from './lampGlowGate';
import { PreviewRig } from './PreviewRig';
import { PreviewDaylight, previewSun } from './previewDaylight';
import { onLampShadowRefresh } from './lampShadows';
import {
  displayBaseLights,
  displayShadowMapSize,
  keyLight,
} from './displayRig';

export function Lights({
  room,
  scene,
  tier: forcedTier,
  inventory,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  /** Test hook; production reads the device once for the session. */
  tier?: DeviceTier;
  inventory?: readonly RenderLight[];
}) {
  const [sessionTier] = useState(deviceTier);
  const tier = forcedTier ?? sessionTier;
  const lightmapApplied = useBakeStore((s) => s.lightmapApplied);
  const viewMode = useBakeStore((s) => s.viewMode);
  const solo = useBakeStore((s) => s.soloId);
  const live = useContext(LightingContext) === 'live' && !lightmapApplied;
  const exterior = useMemo(() => resolveExterior(lightingAtTime(scene.lighting, viewMode)), [scene.lighting, viewMode]);
  const budget = useMemo(() => lightBudget(tier), [tier]);
  const night = exterior.mode === 'MOON';
  const area = polygonArea(room.floorPolygon);
  const daylight = useContext(PreviewDaylight);
  const sun = useMemo(() => previewSun(daylight, area), [daylight, area]);
  return (
    <>
      <KeyLight room={room} exterior={exterior} budget={budget} tier={tier} lightmapApplied={lightmapApplied}
        sun={sun} scale={live ? (sun?.direct && !solo ? 1 : 0) : 1} />
      <DisplayBase mode={exterior.mode} lightmapApplied={lightmapApplied}
        previewScale={live ? (solo ? 0.025 : (night ? 0.105 : 0.085 + 0.46 * (sun?.sky ?? 0))) : 1} />
      {live && inventory && <PreviewRig inventory={inventory} tier={tier} area={area} night={night} />}
    </>
  );
}

/**
 * CV3-02b review 3a: frames the sun's shadow map is redrawn for after a change. More than one, so a change whose
 * objects reach the scene a frame later (a React commit after the store write, a fade applied in another `useFrame`)
 * is in the map too.
 */
export const SUN_SHADOW_REFRESH_FRAMES = 3;

/** Editor store fields that change only the view or the UI around it, never what casts a shadow (see KeyLight). */
export const VIEW_ONLY_KEYS: ReadonlySet<string> = new Set([
  'orbiting',
  'hoveredItemId',
  'hoveredCapturedId',
  'hoveredHandle',
  'hoveredWall',
  'zoomAtLimit',
  'cameraRequest',
  'selectedId',
  'placementNotice',
  'placementNoticeSeq',
  // CV3-05a: the Mutfak tool's view state (its ghost casts no shadow).
  'runNotice',
  'kitchenSheetHeight',
  'kitchenModule',
  'kitchenInsert',
  'kitchenDraft',
  // Merge with task 58: the shell selection and hover only tint the shell.
  'selectedShell',
  'hoveredShell',
  // INS-00: inspect mode and the pose waiting for the rig are camera state only.
  'inspect',
  'pendingCameraPose',
]);

/**
 * S1-03a: the display rig's base, a warm hemisphere (sky from above, a warm near-white "ground" standing in for the light bounced
 * off the floor and walls) plus an ambient light; halved at night, and warm at night (S1-03c: 3000 K half-way to white, at the day's
 * luminance through `gain`). The budget is worked out in `displayRig.ts`.
 */
function DisplayBase({
  previewScale,
  mode,
  lightmapApplied,
}: {
  previewScale: number;
  mode: ReturnType<typeof resolveExterior>['mode'];
  lightmapApplied: boolean;
}) {
  const base = displayBaseLights(mode);
  const scale = lightmapApplied ? 0.08 : previewScale;
  return (
    <>
      <hemisphereLight
        name="display-hemisphere"
        color={base.sky}
        groundColor={base.ground}
        intensity={base.hemisphere * base.gain * scale}
      />
      <ambientLight name="display-ambient" color={base.sky} intensity={base.ambient * base.gain * scale} />
    </>
  );
}

/**
 * Placement keeps the legibility key. Live inspection uses the actual solar elevation and the
 * non-fading shell. The bake already includes directional light and owns it exclusively.
 */
function KeyLight({
  scale,
  sun,
  room,
  exterior,
  budget,
  tier,
  lightmapApplied,
}: {
  room: RoomDocument;
  exterior: ReturnType<typeof resolveExterior>;
  scale: number;
  sun: ReturnType<typeof previewSun>;
  budget: ReturnType<typeof lightBudget>;
  tier: DeviceTier;
  lightmapApplied: boolean;
}) {
  const light = useRef<DirectionalLight | null>(null);
  const params = useMemo(
    () =>
      exteriorLight(room, sun ? { direction: sun.direction, intensity: sun.direct, color: exterior.color } : keyLight(exterior), {
        ...budget,
        exteriorShadowMapSize: displayShadowMapSize(tier),
      }),
    [room, exterior, budget, tier, sun],
  );
  // The sun's shadow camera is fixed to the room, so its map does not depend on the view: it is drawn on demand, not
  // every frame (CV3-02b review 3a). Any editor store change (items, room, structure and opening drafts, products,
  // lighting, camera mode, a drag), a loaded model or recess mask, and an item or wall group appearing or disappearing
  // in a fade (`requestLampShadowRefresh`) redraw it for a few frames; a drag in progress redraws it every frame.
  const pending = useRef(SUN_SHADOW_REFRESH_FRAMES);
  useEffect(() => {
    const refresh = () => {
      pending.current = SUN_SHADOW_REFRESH_FRAMES;
    };
    // Phone round 2: not for view-only changes (an orbit starting or ending, hover, zoom limits, the selection, a notice):
    // they change nothing the sun's map holds, and a pinch, an orbit or a tap made one each. Anything that does show or
    // hide a caster (a fade, a selected item kept half-visible) asks through `requestLampShadowRefresh` itself.
    const offStore = useEditorStore.subscribe((state, previous) => {
      // CV3-05a §8: no shadow redraw during a run drag; one when it ends (drop or cancel).
      if (state.runDrag) return;
      if (previous.runDrag) {
        refresh();
        return;
      }
      for (const key in state)
        if (
          state[key as keyof typeof state] !== previous[key as keyof typeof previous] &&
          !VIEW_ONLY_KEYS.has(key)
        ) {
          refresh();
          return;
        }
    });
    const offModels = onLampShadowRefresh(refresh);
    return () => {
      offStore();
      offModels();
    };
  }, []);
  useFrame(() => {
    const sun = light.current;
    if (!sun) return;
    sun.shadow.autoUpdate = false;
    const st = useEditorStore.getState();
    if (st.runDrag) return;
    if (st.dragging) pending.current = Math.max(pending.current, 1);
    if (pending.current <= 0) return;
    pending.current -= 1;
    sun.shadow.needsUpdate = true;
  });
  useLayoutEffect(() => {
    pending.current = SUN_SHADOW_REFRESH_FRAMES;
    if (!light.current) return;
    light.current.target.position.set(...params.target);
    light.current.target.updateMatrixWorld();
    // three builds the shadow camera's projection once, when the map is created: a room that grew or
    // shrank since then would keep the old frustum and lose the shadows of the items outside it.
    light.current.shadow.camera.updateProjectionMatrix();
  }, [params, scale, lightmapApplied]);
  return (
    <directionalLight
      ref={light}
      position={params.position}
      intensity={lightmapApplied ? 0 : params.intensity * scale}
      color={sun?.color ?? params.color}
      castShadow={!lightmapApplied && scale > 0}
      shadow-mapSize={[params.shadow.mapSize, params.shadow.mapSize]}
      shadow-camera-left={params.shadow.left}
      shadow-camera-right={params.shadow.right}
      shadow-camera-top={params.shadow.top}
      shadow-camera-bottom={params.shadow.bottom}
      shadow-camera-near={params.shadow.near}
      shadow-camera-far={params.shadow.far}
      shadow-bias={params.shadow.bias}
      shadow-normalBias={params.shadow.normalBias}
    />
  );
}
