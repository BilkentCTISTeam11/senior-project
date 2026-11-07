import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type DirectionalLight, type Object3D, type PointLight, type SpotLight } from 'three';
import {
  DAYLIGHT_WHITE,
  exteriorLight,
  INTERIOR_SLOTS,
  lightBudget,
  resolveExterior,
  type resolveFixtureLights,
  roomBounds,
  SPOT_PENUMBRA,
  type DeviceTier,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deviceTier } from '../../lib/device';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { useResolvedLights } from './fixtureLights';
import { onLampShadowRefresh } from './lampShadows';
import { SHADOW_ONLY_LAYER } from './shadowLayers';

// Task 17: tuned down from 1.8 now that the shell actually blocks the sun (task 12/27's own note:
// 1.8 was set so daylit walls were not black when nothing cast a shadow yet). At 1.8 the uniform
// hemisphere fill nearly matched the direct sun's own contribution, so a shadowed wall read almost
// as bright as a sunlit one; measured against real renders (see task 17 report) so the sunny side of
// a window-lit room reads clearly brighter than the rest, while a room with no window on the sun
// side stays dim but readable.
export const AMBIENT_FILL = 1.0;
// Moonlit skylight is far dimmer than daylight skylight in real life, so night mode's fill drops
// with it (task 12) — not to black, so the room stays readable and interior lamps still stand out.
export const AMBIENT_FILL_NIGHT = 0.35;
const hemisphereIntensity = (isMoon: boolean) => 0.9 * (isMoon ? AMBIENT_FILL_NIGHT : AMBIENT_FILL);

export function Lights({
  room,
  scene,
  products,
  tier: forcedTier,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  /** Test hook; production reads the device once for the session. */
  tier?: DeviceTier;
}) {
  const [sessionTier] = useState(deviceTier);
  const tier = forcedTier ?? sessionTier;
  const exterior = useMemo(() => resolveExterior(scene.lighting), [scene.lighting]);
  const budget = useMemo(() => lightBudget(tier), [tier]);
  const { resolved } = useResolvedLights(room, scene, products, tier);
  return (
    <>
      <ExteriorLight room={room} exterior={exterior} budget={budget} />
      <hemisphereLight
        args={[DAYLIGHT_WHITE, '#b8a892', hemisphereIntensity(exterior.mode === 'MOON')]}
      />
      <InteriorLights
        room={room}
        scene={scene}
        products={products}
        tier={tier}
        budget={budget}
        resolved={resolved}
      />
    </>
  );
}

/**
 * CV3-02b review 3a: frames the sun's shadow map is redrawn for after a change. More than one, so a change whose
 * objects reach the scene a frame later (a React commit after the store write, a fade applied in another `useFrame`)
 * is in the map too.
 */
export const SUN_SHADOW_REFRESH_FRAMES = 3;

/** Editor store fields that change only the view or the UI around it, never what casts a shadow (see ExteriorLight). */
export const VIEW_ONLY_KEYS: ReadonlySet<string> = new Set([
  'orbiting', 'hoveredItemId', 'hoveredCapturedId', 'hoveredHandle', 'hoveredWall', 'zoomAtLimit', 'cameraRequest',
  'selectedId', 'placementNotice', 'placementNoticeSeq',
  // CV3-05a: the Mutfak tool's view state (its ghost casts no shadow).
  'runNotice', 'kitchenSheetHeight', 'kitchenModule', 'kitchenInsert', 'kitchenDraft',
]);

function ExteriorLight({
  room,
  exterior,
  budget,
}: {
  room: RoomDocument;
  exterior: ReturnType<typeof resolveExterior>;
  budget: ReturnType<typeof lightBudget>;
}) {
  const light = useRef<DirectionalLight | null>(null);
  // Mark the exterior shadow pass; shell occluders suppress writes for all other lights.
  useEffect(() => {
    light.current?.shadow.camera.layers.enable(SHADOW_ONLY_LAYER);
  }, []);
  const params = useMemo(
    () =>
      exteriorLight(
        room,
        { direction: exterior.direction, intensity: exterior.sunIntensity, color: exterior.color },
        budget,
      ),
    [room, exterior, budget],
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
        if (state[key as keyof typeof state] !== previous[key as keyof typeof previous] && !VIEW_ONLY_KEYS.has(key)) {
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
  useEffect(() => {
    pending.current = SUN_SHADOW_REFRESH_FRAMES;
    if (!light.current) return;
    light.current.target.position.set(...params.target);
    light.current.target.updateMatrixWorld();
    // three builds the shadow camera's projection once, when the map is created: a room that grew or
    // shrank since then would keep the old frustum and lose the shadows of the items outside it.
    light.current.shadow.camera.updateProjectionMatrix();
  }, [params]);
  return (
    <directionalLight
      ref={light}
      position={params.position}
      intensity={params.intensity}
      color={params.color}
      castShadow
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

function InteriorLights({
  room,
  scene,
  products,
  tier,
  budget,
  resolved,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  tier: DeviceTier;
  budget: ReturnType<typeof lightBudget>;
  resolved: ReturnType<typeof resolveFixtureLights>;
}) {
  const shadowLights = useRef<(PointLight | SpotLight | null)[]>([]);
  const parked = roomBounds(room);
  // A slot without a lamp stops re-rendering its shadow map every frame, but the map must exist:
  // a shadow-casting light whose map was never rendered leaves an unbound depth sampler and the
  // whole scene stops drawing. Render every map once, on mount. This is also why a slot's
  // pointLight/spotLight pair, once mounted, must never unmount again just because a fixture's
  // `on` toggle or fixtureType changes — see the comment on FixtureSlot below.
  useEffect(() => {
    shadowLights.current.forEach((light) => {
      if (light) light.shadow.needsUpdate = true;
    });
  }, []);
  // Touch tier renders lamp shadows on demand. Point-light shadows are cube maps (six passes each), so
  // re-rendering them on every pointer move while an item is dragged drops phones to single-digit fps with
  // real product models; refresh once when the drag ends instead.
  const dragging = useEditorStore((s) => s.dragging);
  useEffect(() => {
    if (tier !== 'touch' || dragging) return;
    shadowLights.current.forEach((light) => {
      if (light) light.shadow.needsUpdate = true;
    });
  }, [tier, dragging, scene.items, scene.lighting, room, products]);
  useEffect(() => {
    if (tier !== 'touch') return;
    return onLampShadowRefresh(() => {
      shadowLights.current.forEach((light) => {
        if (light) light.shadow.needsUpdate = true;
      });
    });
  }, [tier]);
  return (
    <>
      {Array.from({ length: INTERIOR_SLOTS }, (_, slot) => (
        <FixtureSlot
          key={slot}
          pointRef={(light) => {
            shadowLights.current[slot * 2] = light;
          }}
          spotRef={(light) => {
            shadowLights.current[slot * 2 + 1] = light;
          }}
          slot={slot}
          light={resolved[slot]}
          park={[parked.cx, parked.height / 2, parked.cz]}
          budget={budget}
          touch={tier === 'touch'}
        />
      ))}
    </>
  );
}

type PointLightRef = (instance: PointLight | null) => void;
type SpotLightRef = (instance: SpotLight | null) => void;

/**
 * One slot always mounts BOTH a pointLight and a spotLight — never just one, and never
 * conditionally swapped for the other — with only the fixture's actual light type left non-zero.
 * A slot that instead swapped element type (pointLight ↔ spotLight) whenever a SPOT fixture's `on`
 * toggle changed which candidate list it belonged to would mount a brand-new shadow-casting light
 * whose map had never been rendered once, which — per the mount-effect comment above — blanks the
 * entire viewport, not just that light. Keeping both permanently mounted avoids that entirely.
 */
function FixtureSlot({
  slot,
  light,
  park,
  budget,
  touch,
  pointRef,
  spotRef,
}: {
  slot: number;
  light: ReturnType<typeof resolveFixtureLights>[number] | undefined;
  park: [number, number, number];
  budget: ReturnType<typeof lightBudget>;
  touch: boolean;
  pointRef: PointLightRef;
  spotRef: SpotLightRef;
}) {
  const isSpot = light?.fixtureType === 'SPOT';
  const spot = useRef<SpotLight | null>(null);
  const target = useRef<Object3D | null>(null);
  const targetPosition = isSpot ? (light!.target ?? light!.position) : park;
  const [targetX, targetY, targetZ] = targetPosition;
  useEffect(() => {
    if (!spot.current || !target.current) return;
    spot.current.target = target.current;
    target.current.updateMatrixWorld();
  }, [targetX, targetY, targetZ]);
  return (
    <>
      <pointLight
        ref={pointRef}
        position={!isSpot ? (light?.position ?? park) : park}
        intensity={!isSpot ? (light?.intensity ?? 0) : 0}
        color={light?.color ?? '#ffffff'}
        distance={!isSpot ? (light?.distance ?? 0) : 0}
        decay={light?.decay ?? 2}
        castShadow={!isSpot && slot < budget.interiorShadows}
        shadow-mapSize={[budget.shadowMapSize, budget.shadowMapSize]}
        shadow-bias={-0.0008}
        shadow-normalBias={0.02}
        // A parked slot (no lamp, or the other light type is active) has intensity 0; three would
        // still render its cube shadow every frame without this.
        shadow-autoUpdate={!touch && !isSpot && light !== undefined}
      />
      <spotLight
        ref={(instance) => {
          spot.current = instance;
          spotRef(instance);
        }}
        position={isSpot ? light!.position : park}
        intensity={isSpot ? light!.intensity : 0}
        color={light?.color ?? '#ffffff'}
        distance={isSpot ? light!.distance : 0}
        decay={light?.decay ?? 2}
        angle={isSpot ? (light!.angle ?? Math.PI / 4) : Math.PI / 4}
        penumbra={SPOT_PENUMBRA}
        castShadow={isSpot && slot < budget.interiorShadows}
        shadow-mapSize={[budget.shadowMapSize, budget.shadowMapSize]}
        shadow-bias={-0.0008}
        shadow-normalBias={0.02}
        shadow-autoUpdate={!touch && isSpot}
      />
      <object3D ref={target} position={targetPosition} />
    </>
  );
}
