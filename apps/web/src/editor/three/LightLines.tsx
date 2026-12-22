import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { DoubleSide, type Group, type Mesh, MeshStandardMaterial } from 'three';
import { designOf, type DesignRoom } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { useExteriorMode } from '../lightingView';
import { renderTag } from '../render/renderTags';
import { builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashOpacity, setLedOn, setLedWashScale } from './ledLook';
import { useLampGlowShown } from './lampGlowGate';
import { useBakedOverlayScale } from './liveCamera';
import { disposeLightLines, lightLineGeometry, lightLineStats, showShell, SHOWN_FROM, type LineMesh, type ShellSurface } from './lightLineMeshes';
import { shellFade } from './shellFade';
import { wallPerf } from './wallPerf';

const STRIP_USER_DATA = Object.freeze(renderTag('keep', { ledStrip: true }));
/** A slot / washer face with the LED on: the Render view's emitter. */
const FACE_USER_DATA = Object.freeze(renderTag('keep', { ledDiffuser: true }));
// LV-10: the bake numbers shell receivers in scene order, so a part hidden by the shell fade must stay counted ('keep').
const KEEP_USER_DATA = Object.freeze(renderTag('keep'));
const WASH_USER_DATA = Object.freeze({ ledWash: true });
const noRaycast = () => null;

/**
 * CV3-11 (spec §4, §7): every light line of the design, one merged mesh set for the whole room (`lightLineMeshes`). Nothing takes a pointer or
 * casts a shadow. "Gizli LED" off darkens the strips and faces and drops the washes and emitters. Parts on a faded wall or ceiling are hidden
 * (`shellFade`, which `RoomShell` writes each frame).
 */
export function LightLines({ room }: { room: RoomDocument }) {
  const lighting = useEditorStore((s) => s.scene?.lighting);
  const ledOn = builtInLedOn(lighting);
  const localTime = useBakeStore((s) => s.viewMode);
  const washOpacity = ledWashOpacity(localTime ? undefined : lighting?.preset, useExteriorMode());
  const design = designOf(room as DesignRoom);

  const geo = useMemo(
    () => (design.lightLines.length ? lightLineGeometry(design.lightLines, { room, wallZones: design.wallZones }) : null),
    [design, room],
  );
  useEffect(() => () => (geo ? disposeLightLines(geo) : undefined), [geo]);

  const materials = useMemo(() => {
    const led = createLedMaterial('light-line-led');
    // Strips and faces are seen from below or inside a groove; the face quads are single-sided by their winding.
    const profile = new MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.9, side: DoubleSide });
    profile.name = 'light-line-profile';
    return { led, profile };
  }, []);
  useEffect(
    () => () => {
      materials.led.dispose();
      materials.profile.dispose();
    },
    [materials],
  );
  // S7-07d: the same gate as every built-in strip; the render and the bake still read the ungated glow.
  const glowShown = useLampGlowShown();
  useLayoutEffect(() => setLedOn(materials.led, ledOn, glowShown), [materials, ledOn, glowShown]);
  const wash = useMemo(() => {
    const m = createLedWashMaterial(washOpacity);
    m.vertexColors = true;
    return m;
  }, [washOpacity]);
  useEffect(() => () => wash.dispose(), [wash]);
  const overlayScale = useBakedOverlayScale();
  useLayoutEffect(() => setLedWashScale(wash, glowShown ? overlayScale : 0), [wash, overlayScale, glowShown]);

  useEffect(() => {
    wallPerf.setLightLines(geo ? lightLineStats(geo, ledOn) : { calls: 0, tris: 0 });
    return () => wallPerf.setLightLines({ calls: 0, tris: 0 });
  }, [geo, ledOn]);

  const group = useRef<Group>(null);
  const shown = useRef({ geo: null as typeof geo, key: -1 });
  useFrame(() => {
    if (!geo) return;
    const visible = (on: ShellSurface) => (on === 'ceiling' ? shellFade.ceiling : (shellFade.walls[on] ?? 1)) >= SHOWN_FROM;
    // One bit per surface, as a number: nothing is built per frame.
    let key = visible('ceiling') ? 1 : 0;
    for (let i = 0; i < shellFade.walls.length; i++) key = key * 2 + (visible(i) ? 1 : 0);
    const fresh = shown.current.geo !== geo || shown.current.key !== key;
    shown.current = { geo, key };
    for (const mesh of (group.current?.children ?? []) as Mesh[]) {
      // A mesh's name ends in its key of `geo`.
      const name = mesh.name.slice('light-line-'.length) as keyof typeof geo;
      const part: LineMesh | null = geo[name];
      if (!part) continue;
      // The emitters stay hidden live; the others are hidden when nothing of them stands on a shown surface.
      if (fresh || mesh.userData.shellShown === undefined) mesh.userData = { ...mesh.userData, shellShown: showShell(part, visible) };
      if (name !== 'emitters') mesh.visible = mesh.userData.shellShown as boolean;
    }
  });

  if (!geo) return null;
  return (
    <group ref={group} name="light-lines">
      {geo.strips && <mesh name="light-line-strips" geometry={geo.strips.geometry} material={materials.led} userData={STRIP_USER_DATA} raycast={noRaycast} />}
      {geo.profile && <mesh name="light-line-profile" geometry={geo.profile.geometry} material={materials.profile} userData={KEEP_USER_DATA} raycast={noRaycast} />}
      {geo.faces && <mesh name="light-line-faces" geometry={geo.faces.geometry} material={materials.led} userData={ledOn ? FACE_USER_DATA : KEEP_USER_DATA} raycast={noRaycast} />}
      {ledOn && geo.emitters && <mesh name="light-line-emitters" geometry={geo.emitters.geometry} material={materials.led} visible={false} userData={FACE_USER_DATA} raycast={noRaycast} />}
      {ledOn && geo.wash && <mesh name="light-line-wash" geometry={geo.wash.geometry} material={wash} userData={WASH_USER_DATA} renderOrder={3} raycast={noRaycast} />}
    </group>
  );
}
