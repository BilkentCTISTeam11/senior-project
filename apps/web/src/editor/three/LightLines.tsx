import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { DoubleSide, type Mesh, MeshStandardMaterial } from 'three';
import { designOf, resolveExterior, type DesignRoom } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { renderTag } from '../render/renderTags';
import { builtInLedOn, createLedMaterial, createLedWashMaterial, ledWashOpacity, setLedOn } from './ledLook';
import { disposeLightLines, lightLineGeometry, lightLineStats, showShell, type LineMesh, type ShellSurface } from './lightLineMeshes';
import { shellFade } from './shellFade';
import { wallPerf } from './wallPerf';

const STRIP_USER_DATA = Object.freeze({ ledStrip: true });
/** A slot / washer face with the LED on: the Render view's emitter. */
const FACE_USER_DATA = Object.freeze(renderTag('keep', { ledDiffuser: true }));
const NO_USER_DATA = Object.freeze({});
const WASH_USER_DATA = Object.freeze({ ledWash: true });
/** A part shows while its wall or the ceiling is at least half shown. */
const SHOWN_FROM = 0.5;
const noRaycast = () => null;

/**
 * CV3-11 (spec §4, §7): every light line of the design, one merged mesh set for the whole room (`lightLineMeshes`). Nothing takes a pointer or
 * casts a shadow. "Gizli LED" off darkens the strips and faces and drops the washes and emitters. Parts on a faded wall or ceiling are hidden
 * (`shellFade`, which `RoomShell` writes each frame).
 */
export function LightLines({ room }: { room: RoomDocument }) {
  const lighting = useEditorStore((s) => s.scene?.lighting);
  const ledOn = builtInLedOn(lighting);
  const washOpacity = ledWashOpacity(lighting?.preset, lighting ? resolveExterior(lighting).mode : 'SUN');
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
  useLayoutEffect(() => setLedOn(materials.led, ledOn), [materials, ledOn]);
  const wash = useMemo(() => {
    const m = createLedWashMaterial(washOpacity);
    m.vertexColors = true;
    return m;
  }, [washOpacity]);
  useEffect(() => () => wash.dispose(), [wash]);

  useEffect(() => {
    wallPerf.setLightLines(geo ? lightLineStats(geo, ledOn) : { calls: 0, tris: 0 });
    return () => wallPerf.setLightLines({ calls: 0, tris: 0 });
  }, [geo, ledOn]);

  const meshes = useRef<Record<string, Mesh | null>>({});
  const shown = useRef({ geo: null as typeof geo, key: -1 });
  useFrame(() => {
    if (!geo) return;
    const visible = (on: ShellSurface) => (on === 'ceiling' ? shellFade.ceiling : (shellFade.walls[on] ?? 1)) >= SHOWN_FROM;
    // One bit per surface, as a number: nothing is built per frame.
    let key = visible('ceiling') ? 1 : 0;
    for (let i = 0; i < shellFade.walls.length; i++) key = key * 2 + (visible(i) ? 1 : 0);
    const fresh = shown.current.geo !== geo || shown.current.key !== key;
    shown.current = { geo, key };
    for (const [name, mesh] of Object.entries(meshes.current)) {
      const part = geo[name as keyof typeof geo] as LineMesh | null;
      if (!mesh || !part) continue;
      // The emitters stay hidden live; the others are hidden when nothing of them stands on a shown surface.
      if (fresh || mesh.userData.shellShown === undefined) mesh.userData = { ...mesh.userData, shellShown: showShell(part, visible) };
      if (name !== 'emitters') mesh.visible = mesh.userData.shellShown as boolean;
    }
  });

  if (!geo) return null;
  const ref = (name: keyof typeof geo) => (mesh: Mesh | null) => {
    meshes.current[name] = mesh;
  };
  return (
    <group name="light-lines">
      {geo.strips && <mesh ref={ref('strips')} name="light-line-strips" geometry={geo.strips.geometry} material={materials.led} userData={STRIP_USER_DATA} raycast={noRaycast} />}
      {geo.profile && <mesh ref={ref('profile')} name="light-line-profile" geometry={geo.profile.geometry} material={materials.profile} raycast={noRaycast} />}
      {geo.faces && <mesh ref={ref('faces')} name="light-line-faces" geometry={geo.faces.geometry} material={materials.led} userData={ledOn ? FACE_USER_DATA : NO_USER_DATA} raycast={noRaycast} />}
      {ledOn && geo.emitters && <mesh ref={ref('emitters')} name="light-line-emitters" geometry={geo.emitters.geometry} material={materials.led} visible={false} userData={FACE_USER_DATA} raycast={noRaycast} />}
      {ledOn && geo.wash && <mesh ref={ref('wash')} name="light-line-wash" geometry={geo.wash.geometry} material={wash} userData={WASH_USER_DATA} renderOrder={3} raycast={noRaycast} />}
    </group>
  );
}
