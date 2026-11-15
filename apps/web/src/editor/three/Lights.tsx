import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type DirectionalLight,
  type Object3D,
  type PointLight,
  type SpotLight,
  type Texture,
} from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import {
  exteriorLight,
  geometricSize,
  INTERIOR_BASE_COLOR,
  INTERIOR_SLOTS,
  effectiveProduct,
  interiorBaseIntensity,
  isCurtain,
  lightBudget,
  maxWindowFills,
  resolveExterior,
  windowFillSlots,
  type resolveFixtureLights,
  roomBounds,
  SPOT_PENUMBRA,
  type DeviceTier,
  type WindowFillLight,
  windowFillLights,
  openGlazedShare,
  curtainLayerRole,
  type CurtainLayerRole,
  designOf,
  effectiveRoom,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deviceTier } from '../../lib/device';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { fittedOpeningIds, resolveOpeningProduct } from '../openings';
import { drawnAsArea, lightAtSlot, useResolvedLights } from './fixtureLights';
import { sceneCanWearCookie } from '../lightOptics';
import { flagMaterialsForUpdate } from './flagMaterials';
import { type CookieMap, planCookieElements, planShadows } from './cookiePlan';
import { ovalCookie, padCookie, washCookie } from './cookieTextures';
import { useCookieSlots } from './useCookieSlots';
import { glassShare, useOpeningGlass } from './glazedOpenings';
import { doorIsOpen, slideSpecOf } from './slidingProduct';
import { onLampShadowRefresh } from './lampShadows';
import { SHADOW_ONLY_LAYER } from './shadowLayers';
import { mergeFillLights, skylightFillLights } from './skylight/skylightFill';
import { useSkylightStatus } from './skylight/skylightStatus';

// Task 57-A: the window fills are RectAreaLights, whose shaders need the LTC lookup tables. Once, before
// any of them renders.
RectAreaLightUniformsLib.init();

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
  // CV2-16a: area lights for panel/linear fixtures, desktop only and only when the viewer chose `high`.
  const quality = useEditorStore((s) => s.lightQuality);
  const areaLights = tier === 'desktop' && quality === 'high';
  // CV2-20 20b (review M5): the spot maps (cookies) of OVAL / WASH. Desktop: a scene with a spot that can wear one is armed from its first
  // frame. Touch (a compile costs the phone seconds): armed on intent, sticky for the session: the Lighting sheet opens, or an OVAL / WASH is
  // already stored; where the browser cannot compile in parallel (no KHR_parallel_shader_compile) touch stays always-armed, because a late
  // arming could not be hidden. Armed never turns off again (removing the maps would recompile).
  const lightingOpen = useEditorStore((s) => s.sheet === 'lighting');
  const gl = useThree((state) => state.gl) as unknown as {
    extensions?: { has?: (name: string) => boolean };
  };
  const canCookie = sceneCanWearCookie(scene, products);
  const hasStoredCookie = !!scene.lighting.fixtures?.some(
    (f) => f.optic === 'OVAL' || f.optic === 'WASH',
  );
  const parallelCompile = !!gl.extensions?.has?.('KHR_parallel_shader_compile');
  const wanted =
    canCookie && (tier === 'desktop' || lightingOpen || hasStoredCookie || !parallelCompile);
  const [armed, setArmed] = useState(wanted);
  if (wanted && !armed) setArmed(true);
  const cookieSlots = useCookieSlots(tier, armed);
  const plan = useMemo(() => planCookieElements(resolved, cookieSlots), [resolved, cookieSlots]);
  const shadows = useMemo(
    () =>
      planShadows(resolved, { cookieSlots, areaLights, interiorShadows: budget.interiorShadows }),
    [resolved, cookieSlots, areaLights, budget.interiorShadows],
  );
  return (
    <>
      <ExteriorLight room={room} exterior={exterior} budget={budget} />
      {/* Task 57-A: a low, neutral base in every camera mode instead of the old sky-white hemisphere,
          which lit a sealed room as if it had no ceiling. Daylight comes in through the openings. */}
      <ambientLight color={INTERIOR_BASE_COLOR} intensity={interiorBaseIntensity(exterior.mode)} />
      <WindowFills
        room={room}
        scene={scene}
        products={products}
        exterior={exterior}
        max={maxWindowFills(tier)}
      />
      <InteriorLights
        room={room}
        scene={scene}
        products={products}
        tier={tier}
        budget={budget}
        plan={plan}
        shadows={shadows}
        areaLights={areaLights}
      />
      {areaLights && <AreaLights room={room} resolved={resolved} />}
    </>
  );
}

/**
 * CV2-16a: the RectAreaLight intensity is luminance (nits) while spot/point intensities are candela. A Lambertian face of
 * luminance L and area A has an on-axis intensity of L·A, so `spot intensity × gain / area` keeps the on-axis brightness of the cone it
 * replaces (gain 1); tuned to 0.5 on the 60 cm Playwright panel at night, where the area light then brightens the view as much as the
 * cone (luminance off 144.68, cone 151.43, area 151.45; at 1 the area light gave 156.97). Recorded for CV2-16a-validation.md.
 */
export const AREA_LIGHT_GAIN = 0.5;
let areaUniformsReady = false;
/** `RectAreaLightUniformsLib.init()` once per page, before the first area light is drawn (never on touch or `standard`). */
function initAreaUniformsOnce() {
  if (areaUniformsReady) return;
  RectAreaLightUniformsLib.init();
  areaUniformsReady = true;
}

/**
 * A FIXED set of `INTERIOR_SLOTS` RectAreaLights, mounted once while `high` is on and parked at intensity 0 like the point/spot pair:
 * toggling lamps never adds or removes a light object, so the light counts in the shader programs stay fixed. The shadow-caster
 * counts can still change (and recompile): in `high` they are min(real point/spot lights, `interiorShadows`) (`shadowSlotsOf`), and in
 * both modes a slot's shadow moves between its point and its spot light with the fixture type. Slot k drives rect k when its light has an area.
 * They light only MeshStandardMaterial/MeshPhysicalMaterial (every room and product material; see the material-types test), never cast
 * shadows, and face down.
 */
function AreaLights({
  room,
  resolved,
}: {
  room: RoomDocument;
  resolved: ReturnType<typeof resolveFixtureLights>;
}) {
  useState(initAreaUniformsOnce);
  const parked = roomBounds(room);
  return (
    <>
      {Array.from({ length: INTERIOR_SLOTS }, (_, slot) => {
        const light = lightAtSlot(resolved, slot);
        const area = light?.area;
        const size = area ? area.width * area.height : 0;
        return (
          <rectAreaLight
            key={slot}
            position={area ? light!.position : [parked.cx, parked.height / 2, parked.cz]}
            // `down`: -Z faces down after the -90° turn about X, then the item's yaw ('YXZ': yaw applied last).
            // `room` (wall/floor): upright, -Z along the item's front (yaw + π), i.e. the wall's inward normal.
            rotation={
              area?.facing === 'room'
                ? [0, area.rotationY + Math.PI, 0, 'YXZ']
                : [-Math.PI / 2, area?.rotationY ?? 0, 0, 'YXZ']
            }
            width={area ? area.width : 0.01}
            height={area ? area.height : 0.01}
            color={light?.color ?? '#ffffff'}
            intensity={area && size > 0 ? (light!.intensity * AREA_LIGHT_GAIN) / size : 0}
          />
        );
      })}
    </>
  );
}

/**
 * Task 57-A: daylight entering through each window, glazed door and open passage, as an area light
 * just inside the opening facing into the room (`windowFillLights`). The slots mounted are the fills
 * needed rounded up to a bucket of 0, 2 or 4 (`windowFillSlots`), unused ones at intensity 0: a sealed
 * room pays for no area light, and adding a window only recompiles the lit materials' shaders when the
 * room crosses a bucket. RectAreaLights cast no shadow and only light Standard/Physical materials.
 *
 * A fitted door/window product counts only once its model has loaded (`useOpeningGlass`); until then,
 * or if it fails, the procedural fallback's finish style decides, as for RoomShell's sun stand-in.
 */
function WindowFills({
  room,
  scene,
  products,
  exterior,
  max,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  exterior: ReturnType<typeof resolveExterior>;
  max: number;
}) {
  const openDoors = useEditorStore((s) => s.openDoors);
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  const ceilingExposure = useEditorStore((s) => s.ceilingExposure);
  const skylightCutFailed = useSkylightStatus((s) => s.cutFailed);
  const glass = useOpeningGlass();
  const fills = useMemo(() => {
    const loaded = new Set(
      [...fittedOpeningIds(room, scene, products, draftOpeningId)].filter((id) => glass.has(id)),
    );
    const glazedOpenings = new Map<string, number>();
    const openGlazedOpenings = new Map<string, number>();
    const openNow: Record<string, true> = {};
    for (const o of room.openings) {
      const share = loaded.has(o.id) ? glassShare(glass.get(o.id)!, o.width, o.height) : 0;
      if (share > 0) glazedOpenings.set(o.id, share);
      // CV2-16g1b-1b-render: a sürme keeps its fixed glazed pane when open and clears a strip as wide as the travel: opening never lowers the fill.
      const travel = loaded.has(o.id) ? glass.get(o.id)!.slideTravel : undefined;
      if (share > 0 && travel !== undefined)
        openGlazedOpenings.set(o.id, openGlazedShare(share, travel, o.width));
      // A slide door counts as open only with a side set (as its pose and caster), whatever a stale flag says.
      if (doorIsOpen(o, slideSpecOf(resolveOpeningProduct(scene, o, products)?.product), openDoors))
        openNow[o.id] = true;
    }
    const curtains = new Map<string, number>();
    // CV2-21 R4: the role of each curtain (type first, name fallback until the catalogue type of 21a0 reaches the editor); only layered rails read it.
    const curtainRoles = new Map<string, CurtainLayerRole>();
    for (const item of scene.items) {
      const product = effectiveProduct(item, products[item.productId]);
      if (product && isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) {
        curtains.set(item.id, geometricSize(product).width);
        curtainRoles.set(item.id, curtainLayerRole(product));
      }
    }
    const windows = windowFillLights(room, scene, exterior, {
      max,
      fittedOpeningIds: loaded,
      glazedOpenings,
      openGlazedOpenings,
      openDoors: openNow,
      curtains,
      curtainRoles,
    });
    // LV-8g-2: a skylight's sky fill shares the window slots (a room without one gets its window fills back untouched).
    // A covered ceiling (a room above) sees no sky, and a skylight whose slab cut failed lets nothing in.
    if (ceilingExposure === 'COVERED' || skylightCutFailed || !scene.designZones?.some((z) => z.kind === 'CEILING_OPENING')) return windows;
    const design = designOf(effectiveRoom(room, { designZones: scene.designZones }));
    return mergeFillLights(windows, skylightFillLights(room, design, exterior, { max }), max);
  }, [room, scene, products, exterior, max, openDoors, draftOpeningId, glass, ceilingExposure, skylightCutFailed]);
  const slots = windowFillSlots(fills.length, max);
  const park = useParkPosition(room);
  return (
    <>
      {Array.from({ length: slots }, (_, slot) => (
        <WindowFillSlot key={slot} fill={fills[slot]} park={park} />
      ))}
    </>
  );
}

/** Where an unused light waits: the room's centre at half height. */
function useParkPosition(room: RoomDocument): [number, number, number] {
  return useMemo(() => {
    const b = roomBounds(room);
    return [b.cx, b.height / 2, b.cz];
  }, [room]);
}

function WindowFillSlot({
  fill,
  park,
}: {
  fill: WindowFillLight | undefined;
  park: [number, number, number];
}) {
  return (
    <rectAreaLight
      name="window-fill"
      position={fill?.position ?? park}
      // A skylight's fill faces down (-z turned to -y), a window's fill is upright; the yaw is applied last as for the fixture area lights.
      rotation={fill && fill.direction[1] < -0.5 ? [-Math.PI / 2, fill.rotationY, 0, 'YXZ'] : [0, fill?.rotationY ?? 0, 0]}
      width={fill?.width ?? 1}
      height={fill?.height ?? 1}
      intensity={fill?.intensity ?? 0}
      color={fill?.color ?? '#ffffff'}
      userData={{ openingId: fill?.openingId ?? null }}
    />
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
  // Merge with task 58: the shell selection and hover only tint the shell.
  'selectedShell',
  'hoveredShell',
  // INS-00: inspect mode and the pose waiting for the rig are camera state only.
  'inspect',
  'pendingCameraPose',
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
    if (useEditorStore.getState().dragging) pending.current = Math.max(pending.current, 1);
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
  plan,
  shadows,
  areaLights,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  tier: DeviceTier;
  budget: ReturnType<typeof lightBudget>;
  /** CV2-20 20b: what each of the six spot elements draws and which map it carries (the identity plan when nothing wears a cookie). */
  plan: ReturnType<typeof planCookieElements>;
  /** Which element casts, as a spot or as a point light: fixed by the identity plan, so picking an optic never changes the program key. */
  shadows: ReturnType<typeof planShadows>;
  areaLights: boolean;
}) {
  const shadowLights = useRef<(PointLight | SpotLight | null)[]>([]);
  const park = useParkPosition(room);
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
  const shadowKey = `${shadows.spot.map(Number).join('')}|${shadows.point.map(Number).join('')}`;
  // Review R3: on the WebKit iPhone profile, after the lights' structure changed at run time (maps added by a late arming, then a caster element
  // left parked), the room's shell stayed undrawn (68 draw calls instead of 141) until every material was flagged for update; programs are cached,
  // so this re-selects them without compiling. Flagged whenever the element types or the caster flags change (not on the first mount, not on a texture swap, and not when the maps are armed: that compile is the warm-up's).
  const rootScene = useThree((state) => state.scene);
  const structureKey = `${shadowKey}|${plan.lights.map((l) => (l ? (l.angle !== undefined ? 'S' : 'P') : '-')).join('')}`;
  const structureSeen = useRef<string | null>(null);
  useEffect(() => {
    const before = structureSeen.current;
    structureSeen.current = structureKey;
    if (before === null || before === structureKey) return;
    flagMaterialsForUpdate(rootScene);
  }, [structureKey, rootScene]);
  // A caster that changed (an area light freed its shadow to the next real light): render its map now.
  useEffect(() => {
    shadowLights.current.forEach((light) => {
      if (light) light.shadow.needsUpdate = true;
    });
  }, [shadowKey]);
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
          light={drawnAsArea(plan.lights[slot], areaLights) ? undefined : plan.lights[slot]}
          cookie={plan.maps[slot]}
          park={park}
          budget={budget}
          castSpot={shadows.spot[slot] ?? false}
          castPoint={shadows.point[slot] ?? false}
          touch={tier === 'touch'}
        />
      ))}
    </>
  );
}

/** S0: the shadow camera's near plane of every map-carrying spot (the default 0.5 m leaves a blind zone under the light). */
const COOKIE_NEAR = 0.05;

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
  light,
  park,
  budget,
  castSpot,
  castPoint,
  touch,
  cookie,
  pointRef,
  spotRef,
}: {
  light: ReturnType<typeof resolveFixtureLights>[number] | undefined;
  park: [number, number, number];
  budget: ReturnType<typeof lightBudget>;
  /**
   * `planShadows`: this element's spot / point light casts the shadow. Fixed per element (not by the light drawn there), because three's program
   * key counts `castShadow` lights whatever their intensity (CV2-20 20b review B1).
   */
  castSpot: boolean;
  castPoint: boolean;
  touch: boolean;
  /** CV2-20 20b: the map this element's spot carries (a padded white one, or a cookie), `undefined` = none. */
  cookie?: CookieMap;
  pointRef: PointLightRef;
  spotRef: SpotLightRef;
}) {
  // CV2-16a: the cone form follows the resolved light (SPOT, PANEL, LINEAR and merged spots carry an angle), not the fixture type.
  const isSpot = light?.angle !== undefined;
  const spot = useRef<SpotLight | null>(null);
  const target = useRef<Object3D | null>(null);
  // A PARKED spot aims 1 m below its parking place, never at itself: a shadow-casting spot whose position equals its target has no direction (its
  // shadow camera and matrices are degenerate) and the WebKit iPhone profile then raised INVALID_OPERATION on every draw of the room's shell, leaving
  // only the background (CV2-20 20b review R3; the per-element caster flags keep a parked spot casting at intensity 0).
  const targetPosition: [number, number, number] = isSpot
    ? (light!.target ?? light!.position)
    : [park[0], park[1] - 1, park[2]];
  const [targetX, targetY, targetZ] = targetPosition;
  useEffect(() => {
    if (!spot.current || !target.current) return;
    spot.current.target = target.current;
    target.current.updateMatrixWorld();
  }, [targetX, targetY, targetZ]);
  const map = cookieTexture(cookie);
  // S0 finding 1 (set in the spot's ref below): a light ignores its cookie for points closer than the shadow camera's near plane along the aim axis (default 0.5 m), which
  // is exactly the wall point a wash lights 0.25 m below itself. Every map-carrying spot gets near = 0.05; the camera is rebuilt for it.
  return (
    <>
      <pointLight
        ref={pointRef}
        position={!isSpot ? (light?.position ?? park) : park}
        intensity={!isSpot ? (light?.intensity ?? 0) : 0}
        color={light?.color ?? '#ffffff'}
        distance={!isSpot ? (light?.distance ?? 0) : 0}
        decay={light?.decay ?? 2}
        castShadow={castPoint}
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
          if (!instance) return;
          // The map is assigned here and not through the `map` prop: R3F turns every texture it assigns to a `map` prop into an sRGB one,
          // and the GPU would then decode the cookie's weights (measured in the editor: the wall wash came out as weight squared).
          if (map) {
            if (instance.map !== map) instance.map = map;
            if (instance.shadow.camera.near !== COOKIE_NEAR) {
              instance.shadow.camera.near = COOKIE_NEAR;
              instance.shadow.camera.updateProjectionMatrix();
            }
          } else if (instance.map) instance.map = null;
        }}
        position={isSpot ? light!.position : park}
        intensity={isSpot ? light!.intensity : 0}
        color={light?.color ?? '#ffffff'}
        distance={isSpot ? light!.distance : 0}
        decay={light?.decay ?? 2}
        angle={isSpot ? (light!.angle ?? Math.PI / 4) : Math.PI / 4}
        penumbra={isSpot ? (light!.penumbra ?? SPOT_PENUMBRA) : SPOT_PENUMBRA}
        castShadow={castSpot}
        shadow-mapSize={[budget.shadowMapSize, budget.shadowMapSize]}
        shadow-bias={-0.0008}
        shadow-normalBias={0.02}
        shadow-autoUpdate={!touch && isSpot}
      />
      <object3D ref={target} position={targetPosition} />
    </>
  );
}

/** The texture of a planned map, stable while the map does not change. */
function cookieTexture(cookie: CookieMap | undefined): Texture | undefined {
  if (!cookie) return undefined;
  if (cookie.kind === 'oval') return ovalCookie();
  if (cookie.kind === 'wash') return washCookie(cookie.distance, cookie.height, cookie.halfAngle);
  return padCookie();
}
