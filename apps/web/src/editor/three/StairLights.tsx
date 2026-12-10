import { useEffect, useMemo } from 'react';
import { DoubleSide } from 'three';
import { resolveExterior, resolveStairLights, type RoomStairView, type StairLightGeometry } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashOpacity } from './ledLook';
import { stairLightGeometry } from './stairLightMeshes';

const noRaycast = () => null;
const STRIP_USER_DATA = Object.freeze({ ledStrip: true });
const WASH_USER_DATA = Object.freeze({ ledWash: true });

/** CV3-11 §4.7: the design's step lights on the stairs of `HomeStairsLayer` (inside its home-frame group). "Gizli LED" off hides them. */
export function StairLights({ view }: { view: RoomStairView }) {
  const zones = useEditorStore((s) => s.scene?.designZones);
  const lighting = useEditorStore((s) => s.scene?.lighting);
  const lights = useMemo(() => resolveStairLights(zones ?? [], view.stairs.flatMap((s) => (s.light ? [s.light] : []))).lights, [zones, view]);
  if (!lights.length || !builtInLedOn(lighting)) return null;
  return <StairLightMeshes lights={lights} washOpacity={ledWashOpacity(lighting?.preset, lighting ? resolveExterior(lighting).mode : 'SUN')} />;
}

/** At most two draw calls for all the stairs: the strips / spots and the wash. */
export function StairLightMeshes({ lights, washOpacity }: { lights: readonly StairLightGeometry[]; washOpacity: number }) {
  const geo = useMemo(() => stairLightGeometry(lights), [lights]);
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
  const wash = useMemo(() => createLedWashMaterial(washOpacity), [washOpacity]);
  useEffect(() => () => wash.dispose(), [wash]);
  return (
    <group name="stair-lights">
      {geo.lit && <mesh name="stair-light-strips" geometry={geo.lit} material={led} userData={STRIP_USER_DATA} raycast={noRaycast} />}
      {geo.wash && <mesh name="stair-light-wash" geometry={geo.wash} material={wash} userData={WASH_USER_DATA} renderOrder={3} raycast={noRaycast} />}
    </group>
  );
}
