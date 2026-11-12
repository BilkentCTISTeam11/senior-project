import { Environment, Html, Line, OrbitControls, OrthographicCamera, Stage } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Suspense, useMemo } from 'react';
import { type Object3D } from 'three';
import { createModelRegistry, disposeTree, GlbMember, useModelRegistry } from '../../components/catalog/glbMembers';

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

/** Shared framing for the orthographic camera and its orbit target. */
export function topViewFrame(rect: PreviewRect | null, size: { width: number; height: number }): { target: [number, number, number]; zoom: number } {
  const cx = rect ? (rect.minX + rect.maxX) / 2 : 0;
  const cz = rect ? (rect.minZ + rect.maxZ) / 2 : 0;
  const w = rect ? rect.maxX - rect.minX : 2;
  const d = rect ? rect.maxZ - rect.minZ : 2;
  return { target: [cx, 0, cz], zoom: Math.min(size.width / (w * 1.4), size.height / (d * 1.4)) };
}

/** Orthographic view straight down, +Z at the bottom of the screen. */
function TopCamera({ frame }: { frame: ReturnType<typeof topViewFrame> }) {
  const [cx, , cz] = frame.target;
  return <OrthographicCamera makeDefault position={[cx, 20, cz]} up={[0, 0, -1]} zoom={frame.zoom} near={0.1} far={60} onUpdate={(c) => c.lookAt(...frame.target)} />;
}

function TopView({ rect }: { rect: PreviewRect | null }) {
  const size = useThree((s) => s.size);
  const frame = topViewFrame(rect, size);
  const [cx, , cz] = frame.target;
  // Equal rectangle values must not re-apply a target and undo the user's pan.
  const target = useMemo<[number, number, number]>(() => [cx, 0, cz], [cx, cz]);
  return (
    <>
      <Environment preset="city" />
      <ambientLight intensity={0.2} />
      <TopCamera frame={{ target, zoom: frame.zoom }} />
      <OrbitControls makeDefault target={target} enablePan enableRotate={false} minDistance={0.4} maxDistance={20} />
    </>
  );
}

export { createModelRegistry, disposeTree };

/**
 * MOD-2 §5: one preset in 3D (perspective with `Stage`, or the top view). Only one is mounted at a time (phone memory); on
 * unmount it clears the GLB cache entries of its URLs and disposes its clones.
 */
export default function ModularPresetCanvas({ members, rect, top }: { members: PreviewMember[]; rect: PreviewRect | null; top: boolean }) {
  const urls = useMemo(() => [...new Set(members.flatMap((m) => (m.glbUrl ? [m.glbUrl] : [])))], [members]);
  const register = useModelRegistry(urls);
  const scene = <Scene members={members} rect={rect} register={register} />;
  return (
    <Canvas shadows={false} camera={{ position: [2.4, 1.8, 2.8], fov: 40 }} className="size-full" dpr={[1, 1.5]}>
      <Suspense key={top ? 'top' : 'perspective'} fallback={null}>
        {top ? (
          <>
            <TopView rect={rect} />
            {scene}
          </>
        ) : (
          <>
            <Stage environment="city" intensity={0.6} shadows={false} adjustCamera={1.4}>
              {scene}
            </Stage>
            <OrbitControls makeDefault enablePan={false} enableRotate minDistance={0.4} maxDistance={20} />
          </>
        )}
      </Suspense>
    </Canvas>
  );
}
