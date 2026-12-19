import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { DoubleSide } from 'three';
import { resolveStairLights, type LightRun, type RoomStairView, type StairLightGeometry } from '@keyif/scene-engine';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { useExteriorMode } from '../lightingView';
import { builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashOpacity, setLedOn, setLedWashScale } from './ledLook';
import { useLampGlowShown } from './lampGlowGate';
import { useBakedOverlayScale } from './liveCamera';
import { showShell, SHOWN_FROM, type ShellSurface } from './lightLineMeshes';
import { shellFade } from './shellFade';
import { spotWall, stairLightGeometry } from './stairLightMeshes';

const noRaycast = () => null;
const STRIP_USER_DATA = Object.freeze({ ledStrip: true });
const WASH_USER_DATA = Object.freeze({ ledWash: true });

/** CV3-11 §4.7: the design's step lights on the stairs of `HomeStairsLayer` (inside its home-frame group). "Gizli LED" off darkens them like every built-in strip, and a wall spot hides with its faded wall. */
export function StairLights({ view }: { view: RoomStairView }) {
  const zones = useEditorStore((s) => s.scene?.designZones);
  const lighting = useEditorStore((s) => s.scene?.lighting);
  const floorPolygon = useEditorStore((s) => s.room?.floorPolygon);
  const localTime = useBakeStore((s) => s.viewMode);
  const exterior = useExteriorMode();
  const wallOf = useMemo(() => (floorPolygon ? (run: LightRun) => spotWall(run, view.frame, floorPolygon) : undefined), [floorPolygon, view]);
  const lights = useMemo(() => resolveStairLights(zones ?? [], view.stairs.flatMap((s) => (s.light ? [s.light] : []))).lights, [zones, view]);
  if (!lights.length) return null;
  return <StairLightMeshes lights={lights} wallOf={wallOf} ledOn={builtInLedOn(lighting)} washOpacity={ledWashOpacity(localTime ? undefined : lighting?.preset, exterior)} />;
}

/** At most two draw calls for all the stairs: the strips / spots and the wash. */
export function StairLightMeshes({
  lights,
  washOpacity,
  ledOn = true,
  wallOf,
}: {
  lights: readonly StairLightGeometry[];
  washOpacity: number;
  ledOn?: boolean;
  wallOf?: ((run: LightRun) => number | null) | undefined;
}) {
  const geo = useMemo(() => stairLightGeometry(lights, wallOf), [lights, wallOf]);
  useEffect(
    () => () => {
      geo.lit?.dispose();
      geo.wash?.dispose();
    },
    [geo],
  );
  const led = useMemo(() => {
    const m = createLedMaterial('stair-light-led');
    m.side = DoubleSide;
    return m;
  }, []);
  useEffect(() => () => led.dispose(), [led]);
  const glowShown = useLampGlowShown();
  useLayoutEffect(() => setLedOn(led, ledOn, glowShown), [led, ledOn, glowShown]);
  const wash = useMemo(() => createLedWashMaterial(washOpacity), [washOpacity]);
  useEffect(() => () => wash.dispose(), [wash]);
  const overlayScale = useBakedOverlayScale();
  useLayoutEffect(() => setLedWashScale(wash, glowShown ? overlayScale : 0), [wash, overlayScale, glowShown]);
  const shown = useRef({ geo: null as typeof geo | null, key: '' });
  useFrame(() => {
    const spots = geo.spots;
    if (!spots) return;
    const visible = (on: ShellSurface) => (on === 'ceiling' ? shellFade.ceiling : (shellFade.walls[on] ?? 1)) >= SHOWN_FROM;
    const key = spots.parts.map((p) => (visible(p.on) ? '1' : '0')).join('');
    if (shown.current.geo === geo && shown.current.key === key) return;
    shown.current = { geo, key };
    showShell(spots, visible);
  });
  return (
    <group name="stair-lights">
      {geo.lit && <mesh name="stair-light-strips" geometry={geo.lit} material={led} userData={STRIP_USER_DATA} raycast={noRaycast} />}
      {ledOn && geo.wash && <mesh name="stair-light-wash" geometry={geo.wash} material={wash} userData={WASH_USER_DATA} renderOrder={3} raycast={noRaycast} />}
    </group>
  );
}
