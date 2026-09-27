import { type Ref, useEffect, useMemo, useRef, useState } from 'react';
import { type DirectionalLight, type PointLight } from 'three';
import {
  DAYLIGHT_WHITE,
  DEFAULT_FIXTURE_COLOR,
  DEFAULT_FIXTURE_INTENSITY,
  exteriorLight,
  INTERIOR_SLOTS,
  lightBudget,
  resolveExterior,
  resolveFixtureLights,
  roomBounds,
  type DeviceTier,
  type FixtureDims,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deviceTier } from '../../lib/device';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { onLampShadowRefresh } from './lampShadows';

export const AMBIENT_FILL = 1.8;
const HEMISPHERE_INTENSITY = 0.9 * AMBIENT_FILL;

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
  const fixtureProducts = useMemo(
    () =>
      new Map(
        Object.values(products).map((product) => [
          product.id,
          {
            productId: product.id,
            fixtureType: product.fixtureType as FixtureDims['fixtureType'],
            width: product.width,
            depth: product.depth,
            height: product.height,
            anchorType: product.anchorType,
          },
        ]),
      ),
    [products],
  );
  const resolved = useMemo(
    () =>
      resolveFixtureLights({
        room,
        scene,
        fixtures: fixtureProducts,
        defaults: { color: DEFAULT_FIXTURE_COLOR, intensity: DEFAULT_FIXTURE_INTENSITY },
        budget,
      }),
    [room, scene, fixtureProducts, budget],
  );
  return (
    <>
      <ExteriorLight room={room} exterior={exterior} budget={budget} />
      <hemisphereLight args={[DAYLIGHT_WHITE, '#b8a892', HEMISPHERE_INTENSITY]} />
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
  const params = useMemo(
    () =>
      exteriorLight(
        room,
        { direction: exterior.direction, intensity: exterior.sunIntensity, color: exterior.color },
        budget,
      ),
    [room, exterior, budget],
  );
  useEffect(() => {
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
  const pointLights = useRef<(PointLight | null)[]>([]);
  const parked = roomBounds(room);
  // A slot without a lamp stops re-rendering its shadow map every frame, but the map must exist:
  // a shadow-casting light whose map was never rendered leaves an unbound depth sampler and the
  // whole scene stops drawing. Render every map once, on mount.
  useEffect(() => {
    pointLights.current.forEach((light) => {
      if (light) light.shadow.needsUpdate = true;
    });
  }, []);
  // Touch tier renders lamp shadows on demand. Point-light shadows are cube maps (six passes each), so
  // re-rendering them on every pointer move while an item is dragged drops phones to single-digit fps with
  // real product models; refresh once when the drag ends instead.
  const dragging = useEditorStore((s) => s.dragging);
  useEffect(() => {
    if (tier !== 'touch' || dragging) return;
    pointLights.current.forEach((light) => {
      if (light) light.shadow.needsUpdate = true;
    });
  }, [tier, dragging, scene.items, scene.lighting, room, products]);
  useEffect(() => {
    if (tier !== 'touch') return;
    return onLampShadowRefresh(() => {
      pointLights.current.forEach((light) => {
        if (light) light.shadow.needsUpdate = true;
      });
    });
  }, [tier]);
  return (
    <>
      {Array.from({ length: INTERIOR_SLOTS }, (_, slot) => (
        <FixtureSlot
          key={slot}
          lightRef={(light) => {
            pointLights.current[slot] = light;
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

function FixtureSlot({
  slot,
  light,
  park,
  budget,
  touch,
  lightRef,
}: {
  slot: number;
  light: ReturnType<typeof resolveFixtureLights>[number] | undefined;
  park: [number, number, number];
  budget: ReturnType<typeof lightBudget>;
  touch: boolean;
  lightRef: Ref<PointLight>;
}) {
  return (
    <pointLight
      ref={lightRef}
      position={light?.position ?? park}
      intensity={light?.intensity ?? 0}
      color={light?.color ?? '#ffffff'}
      distance={light?.distance ?? 0}
      decay={light?.decay ?? 2}
      castShadow={slot < budget.interiorShadows}
      shadow-mapSize={[budget.shadowMapSize, budget.shadowMapSize]}
      shadow-bias={-0.0008}
      shadow-normalBias={0.02}
      // A parked slot (no lamp) has intensity 0; three would still render its cube shadow every frame.
      shadow-autoUpdate={!touch && light !== undefined}
    />
  );
}
