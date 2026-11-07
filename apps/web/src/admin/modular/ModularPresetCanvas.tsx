import { Html, Line, OrbitControls, OrthographicCamera, Stage, useGLTF } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { type Material, type Mesh, type Object3D, type Texture } from 'three';

export interface PreviewMember {
  itemId: string;
  moduleKey: string;
  x: number;
  z: number;
  rotationY: number;
  /** The nominal footprint (metres), used for the grey box of an unmapped member. */
  width: number;
  depth: number;
  /** `mobileGlbUrl ?? glbUrl` of the mapped product in the selected finish, or null (unmapped). */
  glbUrl: string | null;
}

export interface PreviewRect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

const BOX_HEIGHT = 0.8;

/**
 * A member's model exactly as the editor draws it: the glTF is already in the normalised frame (+Z front, origin at the
 * footprint centre, MOD-0), so no scale or offset is applied here and `Stage` never touches an individual member.
 */
function GlbMember({ url, register }: { url: string; register: (url: string, clone: Object3D) => void }) {
  const { scene } = useGLTF(url);
  const clone = useMemo(() => {
    const c = scene.clone(true);
    register(url, c);
    return c;
  }, [scene, url, register]);
  return <primitive object={clone} />;
}

function GreyBox({ member }: { member: PreviewMember }) {
  return (
    <group>
      <mesh position={[0, BOX_HEIGHT / 2, 0]}>
        <boxGeometry args={[member.width, BOX_HEIGHT, member.depth]} />
        <meshStandardMaterial color="#9ca3af" transparent opacity={0.85} />
      </mesh>
      <Html position={[0, BOX_HEIGHT + 0.05, 0]} center distanceFactor={6} style={{ pointerEvents: 'none' }}>
        <span className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 font-mono text-[11px] text-ink-900">{member.moduleKey}</span>
      </Html>
    </group>
  );
}

function Scene({ members, rect, register }: { members: PreviewMember[]; rect: PreviewRect | null; register: (url: string, clone: Object3D) => void }) {
  const outline: [number, number, number][] | null = rect
    ? [
        [rect.minX, 0.01, rect.minZ],
        [rect.maxX, 0.01, rect.minZ],
        [rect.maxX, 0.01, rect.maxZ],
        [rect.minX, 0.01, rect.maxZ],
        [rect.minX, 0.01, rect.minZ],
      ]
    : null;
  return (
    <>
      {members.map((m) => (
        <group key={m.itemId} position={[m.x, 0, m.z]} rotation={[0, m.rotationY, 0]}>
          {m.glbUrl ? (
            <Suspense fallback={<GreyBox member={m} />}>
              <GlbMember url={m.glbUrl} register={register} />
            </Suspense>
          ) : (
            <GreyBox member={m} />
          )}
        </group>
      ))}
      {outline && rect && (
        <>
          <Line points={outline} color="#c2410c" lineWidth={2} />
          <Html position={[(rect.minX + rect.maxX) / 2, 0.02, rect.maxZ + 0.12]} center distanceFactor={6} style={{ pointerEvents: 'none' }}>
            <span className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-900">
              {Math.round((rect.maxX - rect.minX) * 100)} × {Math.round((rect.maxZ - rect.minZ) * 100)} cm
            </span>
          </Html>
        </>
      )}
    </>
  );
}

/** Orthographic view straight down (the MOD-0 gap check against the 1 cm rule), +Z at the bottom of the screen. */
function TopCamera({ rect }: { rect: PreviewRect | null }) {
  const size = useThree((s) => s.size);
  const cx = rect ? (rect.minX + rect.maxX) / 2 : 0;
  const cz = rect ? (rect.minZ + rect.maxZ) / 2 : 0;
  const w = rect ? rect.maxX - rect.minX : 2;
  const d = rect ? rect.maxZ - rect.minZ : 2;
  const zoom = Math.min(size.width / (w * 1.4), size.height / (d * 1.4));
  return <OrthographicCamera makeDefault position={[cx, 20, cz]} up={[0, 0, -1]} zoom={zoom} near={0.1} far={60} onUpdate={(c) => c.lookAt(cx, 0, cz)} />;
}

const isTexture = (v: unknown): v is Texture => typeof v === 'object' && v !== null && (v as Texture).isTexture === true;

/** Dispose a clone's geometry, its materials and every texture slot of them (`map`, `normalMap`, `roughnessMap`, …). */
export function disposeTree(root: Object3D) {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const value of Object.values(material as Material)) if (isTexture(value)) value.dispose();
      material.dispose();
    }
  });
}

/**
 * The clones of a canvas, per GLB URL. `release` clears the URL from the `useGLTF` cache and disposes its clones; a URL that
 * is still in the scene (a finish change keeps some products) is never released.
 */
export function createModelRegistry(clear: (url: string) => void = (url) => useGLTF.clear(url)) {
  const byUrl = new Map<string, Set<Object3D>>();
  return {
    register(url: string, clone: Object3D) {
      const set = byUrl.get(url) ?? new Set<Object3D>();
      set.add(clone);
      byUrl.set(url, set);
    },
    release(urls: Iterable<string>) {
      for (const url of urls) {
        clear(url);
        for (const clone of byUrl.get(url) ?? []) disposeTree(clone);
        byUrl.delete(url);
      }
    },
    urls: () => [...byUrl.keys()],
  };
}

/**
 * MOD-2 §5: one preset in 3D (perspective with `Stage`, or the top view). Only one is mounted at a time (phone memory); on
 * unmount it clears the GLB cache entries of its URLs and disposes its clones.
 */
export default function ModularPresetCanvas({ members, rect, top }: { members: PreviewMember[]; rect: PreviewRect | null; top: boolean }) {
  const [registry] = useState(() => createModelRegistry());
  const urls = useMemo(() => [...new Set(members.flatMap((m) => (m.glbUrl ? [m.glbUrl] : [])))], [members]);
  const register = useMemo(() => (url: string, clone: Object3D) => registry.register(url, clone), [registry]);
  const previous = useRef<string[]>([]);
  // A finish change: release only the URLs that left the scene (the others are still drawn).
  useEffect(() => {
    registry.release(previous.current.filter((u) => !urls.includes(u)));
    previous.current = urls;
  }, [registry, urls]);
  // Unmount: release everything this canvas loaded.
  useEffect(() => () => registry.release([...new Set([...previous.current, ...registry.urls()])]), [registry]);
  const scene = <Scene members={members} rect={rect} register={register} />;
  return (
    <Canvas shadows={false} camera={{ position: [2.4, 1.8, 2.8], fov: 40 }} className="size-full" dpr={[1, 1.5]}>
      <Suspense fallback={null}>
        {top ? (
          <>
            <ambientLight intensity={1.2} />
            <directionalLight position={[2, 10, 2]} intensity={1.2} />
            <TopCamera rect={rect} />
            {scene}
          </>
        ) : (
          <Stage environment="city" intensity={0.6} shadows={false} adjustCamera={1.4}>
            {scene}
          </Stage>
        )}
      </Suspense>
      <OrbitControls makeDefault enablePan={top} enableRotate={!top} minDistance={0.4} maxDistance={20} />
    </Canvas>
  );
}
