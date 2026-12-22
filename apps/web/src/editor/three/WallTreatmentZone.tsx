import { useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import type { MeshStandardMaterial } from 'three';
import { CABINET_MATERIAL_KEYS, type ResolvedWallZone } from '@keyif/scene-engine';
import type { MaterialRef, WallPanelStyle } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from '../bake/bake.store';
import { useExteriorMode } from '../lightingView';
import { cabinetLookOf, type CabinetLook } from '../materials';
import type { Rect } from '../designWalls/wallFrame';
import { createCabinetMaterial, useCabinetEnvIntensity, useCabinetEnvironment } from './cabinetMaterials';
import type { WallFrameLike } from './designWallGeometry';
import { builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashOpacity, setLedOn, setLedWashScale, tintLedByVertex } from './ledLook';
import { useLampGlowShown } from './lampGlowGate';
import { useBakedOverlayScale } from './liveCamera';
import { renderTag } from '../render/renderTags';
import { disposeWallTreatment, wallTreatmentGeometry, wallTreatmentStats } from './wallTreatmentMeshes';
import { wallPerf } from './wallPerf';

/** The cabinet key a panel without its own finish starts from (spec §4.1: wood for çıta / lambri, white lake for boiserie / flat). */
export const WALL_PANEL_DEFAULT_KEY: Readonly<Record<WallPanelStyle, string>> = Object.freeze({
  SLAT: 'front.oak-light',
  BOARD: 'front.oak-light',
  FRAMED: 'front.white-matt',
  FLAT: 'front.white-matt',
});

/**
 * The storage look of a finish when it names a cabinet front / carcass key (the shared `grains` cache, so a lambri matches a wardrobe in the same
 * oak), else null (a wall paint, library key or product: drawn with the shell's own surface material).
 */
export function cabinetLookOfFinish(finish: MaterialRef | undefined): CabinetLook | null {
  if (!finish || finish.productId) return null;
  for (const slot of ['front', 'carcass'] as const)
    if ((CABINET_MATERIAL_KEYS[slot] as readonly string[]).includes(finish.key)) return cabinetLookOf(slot, { materialKey: finish.key });
  return null;
}

/** The Render view's tags: the diffuser is hidden live but drawn (as the capped emitter) in the tracer; the wash is dropped there. */
const DIFFUSER_USER_DATA = Object.freeze(renderTag('keep', { ledDiffuser: true }));
const BACK_DIFFUSER_USER_DATA = Object.freeze(renderTag('keep', { ledDiffuser: true, ledGlowScale: 0.15 }));
const STRIP_USER_DATA = Object.freeze({ ledStrip: true });
const WASH_USER_DATA = Object.freeze({ ledWash: true });

/**
 * CV3-10-2: one treated wall zone (a lining with a relief `panel` and/or `recesses`), inside its wall's fade group. One merged geometry per part
 * (`wallTreatmentMeshes`): panel, lining (with recess cavities and shelves), strips, wash: ≤ 4 calls per zone (+1 per distinct recess
 * `backFinish`). Cabinet finishes use the storage materials (grain, relief, env map, edge band); other finishes the shell's surface material
 * (`surface`). Nothing takes a pointer (a click still selects the wall). The materials carry `userData.base`, so `applyAlpha` fades them with the wall.
 */
export function WallTreatmentZone({
  zone,
  wall,
  openings,
  ceilingHeight,
  bodyColor,
  surface,
}: {
  zone: ResolvedWallZone;
  wall: WallFrameLike;
  openings: readonly Rect[];
  ceilingHeight: number;
  bodyColor: string;
  surface: (finish: MaterialRef) => ReactNode;
}) {
  const environment = useCabinetEnvironment();
  const lighting = useEditorStore((s) => (s.aiPreview ?? s.scene)?.lighting);
  const localTime = useBakeStore((s) => s.viewMode);
  const ledOn = builtInLedOn(lighting);
  const washOpacity = ledWashOpacity(localTime ? undefined : lighting?.preset, useExteriorMode());

  const geo = useMemo(() => wallTreatmentGeometry(zone, wall, { openings, ceilingHeight, finishKey: finishKeyOf }), [zone, wall, openings, ceilingHeight]);
  useEffect(() => () => disposeWallTreatment(geo), [geo]);

  // Panel and lining share one finish: the panel's (or its style default); a lining with recesses only takes the zone's finish or the wall body.
  const finish: MaterialRef | undefined = zone.panel ? (zone.panel.finish ?? { key: WALL_PANEL_DEFAULT_KEY[zone.panel.style] }) : zone.finish;
  const look = cabinetLookOfFinish(finish);
  const lookKey = look ? `${look.key ?? ''}|${look.def.color}` : '';
  const backLooks = useMemo(() => {
    const keys = new Set((geo?.recessBacks ?? []).map((b) => cabinetLookOfFinish(b.finish)?.key).filter((k): k is NonNullable<typeof k> => !!k));
    return [...keys];
  }, [geo]);
  const materials = useMemo(() => {
    const out: Record<string, MeshStandardMaterial> = {};
    const make = (l: CabinetLook) => {
      const m = createCabinetMaterial(l, environment, false, true);
      m.userData.base = 1;
      return m;
    };
    if (look) out.main = make(look);
    for (const key of backLooks) out[`back:${key}`] = make(cabinetLookOfFinish({ key })!);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lookKey` names the look
  }, [lookKey, backLooks, environment]);
  useCabinetEnvIntensity(materials);
  useEffect(() => () => Object.values(materials).forEach((m) => m.dispose()), [materials]);

  const tinted = !!geo?.strips?.getAttribute('color');
  const led = useMemo(() => {
    const m = createLedMaterial('wall-led');
    m.userData.base = 1;
    if (tinted) tintLedByVertex(m);
    return m;
  }, [tinted]);
  // The emitters never carry the vertex tint: their geometries have no colours.
  const emitter = useMemo(() => {
    const m = createLedMaterial('wall-led-emitter');
    m.userData.base = 1;
    return m;
  }, []);
  useEffect(() => () => emitter.dispose(), [emitter]);
  // S7-07d: the strip glow and its wash show only while a bake is applied (the diffuser face, L4, stays on the switch for the render).
  const glowShown = useLampGlowShown();
  useLayoutEffect(() => setLedOn(led, ledOn, glowShown), [led, ledOn, glowShown]);
  useEffect(() => () => led.dispose(), [led]);
  const wash = useMemo(() => createLedWashMaterial(washOpacity), [washOpacity]);
  useEffect(() => () => wash.dispose(), [wash]);
  // S7-07c (D13): under the baked camera the wash follows the night share (min(1, share)); 1 elsewhere. S7-07d: 0 before a bake is applied
  // (an additive black quad adds nothing; it stays mounted, so the gate never compiles its program).
  const overlayScale = useBakedOverlayScale();
  useLayoutEffect(() => setLedWashScale(wash, glowShown ? overlayScale : 0), [wash, overlayScale, glowShown]);

  useEffect(() => {
    wallPerf.set(zone.zoneId, wallTreatmentStats(geo, ledOn));
    return () => wallPerf.delete(zone.zoneId);
  }, [geo, ledOn, zone.zoneId]);

  if (!geo) return null;
  const id = zone.zoneId;
  const main = materials.main;
  const plain = <meshStandardMaterial color={bodyColor} roughness={0.9} transparent userData={{ base: 1 }} />;
  const mainNode = main ? null : finish ? surface(finish) : plain;
  return (
    <group name={`wall-treatment:${id}`}>
      {geo.panel && (
        <mesh name={`wall-panel:${id}`} geometry={geo.panel} receiveShadow raycast={() => null} {...(main ? { material: main } : {})}>
          {mainNode}
        </mesh>
      )}
      {geo.lining && (
        <mesh name={`wall-lining:${id}`} geometry={geo.lining} receiveShadow raycast={() => null} {...(main ? { material: main } : {})}>
          {mainNode}
        </mesh>
      )}
      {geo.recessBacks.map((b) => {
        const own = materials[`back:${cabinetLookOfFinish(b.finish)?.key ?? ''}`];
        return (
          <mesh key={finishKeyOf(b.finish)} name={`wall-recess-back:${id}`} geometry={b.geometry} receiveShadow raycast={() => null} {...(own ? { material: own } : {})}>
            {own ? null : surface(b.finish)}
          </mesh>
        );
      })}
      {geo.strips && <mesh name={`wall-led-strip:${id}`} geometry={geo.strips} material={led} userData={STRIP_USER_DATA} raycast={() => null} />}
      {ledOn && geo.diffuser && <mesh name={`wall-led-diffuser:${id}`} geometry={geo.diffuser} material={emitter} visible={false} userData={DIFFUSER_USER_DATA} raycast={() => null} />}
      {ledOn && geo.backDiffuser && <mesh name={`wall-led-back:${id}`} geometry={geo.backDiffuser} material={emitter} visible={false} userData={BACK_DIFFUSER_USER_DATA} raycast={() => null} />}
      {ledOn && geo.wash && <mesh name={`wall-led-wash:${id}`} geometry={geo.wash} material={wash} userData={WASH_USER_DATA} renderOrder={3} raycast={() => null} />}
    </group>
  );
}

const finishKeyOf = (f: MaterialRef): string => `${f.productId ?? ''}|${f.variantId ?? ''}|${f.colorHex ?? ''}|${f.key}`;
