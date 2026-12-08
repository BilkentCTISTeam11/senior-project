import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  AdditiveBlending,
  Color,
  type InstancedMesh,
  InstancedBufferAttribute,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  Vector3,
} from 'three';
import { resolveExterior } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { renderExclude } from '../render/renderTags';
import { HALO_CAMERA_OFFSET, haloGradient, haloItemId, haloOpacity, haloSources } from './fixtureHalo';
import { inspectedItemAlpha, itemFadeAlpha, shellFade } from './shellFade';

/** Instances allocated up front (grown in steps when a scene has more), so a lamp switched on never rebuilds the mesh. */
const HALO_CAPACITY_STEP = 64;
/** Per-frame scratch (reused every frame, never kept). */
const MATRIX = new Matrix4();
const AT = new Vector3();
const TO_CAMERA = new Vector3();
const SCALE = new Vector3();
const COLOR = new Color();

/**
 * S1-03b: the glow halos of every switched-on fixture, ONE InstancedMesh of camera-facing additive quads (one draw call for all of them).
 * Always mounted, also with no lamp on (count 0): its one program exists either way, so switching lamps never compiles a shader. The quads
 * never take a ray, never cast or receive a shadow, write no depth and skip tone mapping. `material.userData.base` holds the day/night
 * strength; the per-fixture item / wall / ceiling fade (`itemFadeAlpha`, as its item applies it) and the dimmer scale the instance colour,
 * which for an additive quad is the same as scaling its opacity. Tagged `glow-halo`: the Render view drops it (it has its own lights), the
 * presentation mode keeps it (content).
 */
export function FixtureHalos({
  room,
  scene,
  products,
}: {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
}) {
  const sources = useMemo(() => haloSources(room, scene, products), [room, scene, products]);
  const mode = resolveExterior(scene.lighting).mode;
  const opacity = haloOpacity(mode);
  const capacity = Math.max(HALO_CAPACITY_STEP, Math.ceil(sources.length / HALO_CAPACITY_STEP) * HALO_CAPACITY_STEP);
  const geometry = useMemo(() => new PlaneGeometry(1, 1), []);
  const material = useMemo(
    () =>
      new MeshBasicMaterial({
        map: haloGradient(),
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        name: 'fixture-halo',
      }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  const mesh = useRef<InstancedMesh>(null);
  // The instance colours exist before the first frame is drawn (an instanceColor added later would change the program); the mesh is
  // remounted (keyed) when the capacity grows, and gets its own attribute then.
  useLayoutEffect(() => {
    const target = mesh.current;
    if (target && (!target.instanceColor || target.instanceColor.count !== capacity))
      target.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  }, [capacity]);
  useFrame(({ camera }) => {
    const target = mesh.current;
    const colors = target?.instanceColor;
    if (!target || !colors) return;
    // The day/night strength: `userData.base` is the resting opacity the fades and the render hand-over read (as `ledLook.ts`).
    const haloMaterial = target.material as MeshBasicMaterial;
    haloMaterial.userData.base = opacity;
    haloMaterial.opacity = opacity;
    const selectedId = useEditorStore.getState().selectedId;
    let count = 0;
    for (const source of sources) {
      const itemId = haloItemId(source.id);
      const faded = inspectedItemAlpha(itemId, itemFadeAlpha({ anchor: source.anchor ?? '', ...(source.wallIndex === undefined ? {} : { wallIndex: source.wallIndex }) }, shellFade));
      // As its item: the selected lamp stays at least half visible.
      const alpha = itemId === selectedId ? Math.max(0.5, faded) : faded;
      const weight = source.strength * alpha;
      if (weight <= 0.002 || count >= colors.count) continue;
      AT.set(...source.position);
      TO_CAMERA.copy(camera.position).sub(AT);
      const distance = TO_CAMERA.length();
      // Pulled toward the camera (never past it), facing it: the quad shares the camera's orientation.
      if (distance > 1e-6) AT.addScaledVector(TO_CAMERA, Math.min(HALO_CAMERA_OFFSET, distance * 0.5) / distance);
      SCALE.set(source.diameter, source.diameter, 1);
      MATRIX.compose(AT, camera.quaternion, SCALE);
      target.setMatrixAt(count, MATRIX);
      COLOR.set(source.color).multiplyScalar(weight);
      colors.setXYZ(count, COLOR.r, COLOR.g, COLOR.b);
      count += 1;
    }
    target.count = count;
    target.instanceMatrix.needsUpdate = true;
    if (target.instanceColor) target.instanceColor.needsUpdate = true;
  });
  return (
    <instancedMesh
      key={capacity}
      ref={mesh}
      name="fixture-halos"
      args={[geometry, material, capacity]}
      frustumCulled={false}
      renderOrder={2}
      castShadow={false}
      receiveShadow={false}
      raycast={() => null}
      {...renderExclude('glow-halo')}
    />
  );
}
