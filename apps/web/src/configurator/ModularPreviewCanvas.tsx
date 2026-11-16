import { Bounds, ContactShadows, Html, Line, OrbitControls, useBounds } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { GlbMember, useModelRegistry } from '../components/catalog/glbMembers';
import { type MemberView, previewFitMargin, previewSignature } from './modular.logic';

export interface PreviewRect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface ModularPreviewCanvasProps {
  members: MemberView[];
  rect: PreviewRect | null;
  selectedItemId: string | null;
  onSelect: (itemId: string | null) => void;
  /** Overall width × depth (and height) in metres; null hides the dimension lines (the group does not lay out). */
  dimensions: { width: number; depth: number; height?: number } | null;
  /** MOD-9c: STORAGE shows W × D × H (a height line) and refits the camera when the tallest member changes. */
  showHeight?: boolean;
  /** The canvas was created (the host's `ready`). */
  onReady?: () => void;
  /** The WebGL context was lost: the page replaces the canvas with a retry panel. */
  onContextLost?: () => void;
}

const cm = (m: number) => Math.round(m * 100);

/** MOD-9c: the placeholder box is as tall as the module's mapped product in its current finish (0.8 m when unknown). */
function GreyBox({ member }: { member: MemberView }) {
  return (
    <mesh name={`grey-${member.itemId}`} position={[0, member.height / 2, 0]}>
      <boxGeometry args={[member.width, member.height, member.depth]} />
      <meshStandardMaterial color="#9ca3af" transparent opacity={0.85} />
    </mesh>
  );
}

/** A model that fails to load shows its nominal box instead of taking the whole canvas down. */
class MemberBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Re-fits the camera when the group's extent changes (an edit), not on every render. */
function Refit({ signature }: { signature: string }) {
  const bounds = useBounds();
  useEffect(() => {
    bounds.refresh().clip().fit();
  }, [bounds, signature]);
  return null;
}

const rectLine = (corners: [number, number][], y: number): [number, number, number][] =>
  [...corners, corners[0]!].map(([x, z]) => [x, y, z]);

function Dimensions({ rect, dimensions, showHeight }: { rect: PreviewRect; dimensions: { width: number; depth: number; height?: number }; showHeight: boolean }) {
  const zFront = rect.maxZ + 0.18;
  const xSide = rect.maxX + 0.18;
  const height = showHeight ? dimensions.height : undefined;
  return (
    <>
      <Line points={[[rect.minX, 0.01, zFront], [rect.maxX, 0.01, zFront]]} color="#c2410c" lineWidth={2} />
      <Html position={[(rect.minX + rect.maxX) / 2, 0.02, zFront + 0.1]} center distanceFactor={6} style={{ pointerEvents: 'none' }}>
        <span data-testid="dimension-width" className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-900">
          {cm(dimensions.width)} cm
        </span>
      </Html>
      <Line points={[[xSide, 0.01, rect.minZ], [xSide, 0.01, rect.maxZ]]} color="#c2410c" lineWidth={2} />
      <Html position={[xSide + 0.1, 0.02, (rect.minZ + rect.maxZ) / 2]} center distanceFactor={6} style={{ pointerEvents: 'none' }}>
        <span data-testid="dimension-depth" className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-900">
          {cm(dimensions.depth)} cm
        </span>
      </Html>
      {height !== undefined && height > 0 && (
        <>
          <Line points={[[xSide, 0, rect.minZ], [xSide, height, rect.minZ]]} color="#c2410c" lineWidth={2} />
          <Html position={[xSide + 0.1, height / 2, rect.minZ]} center distanceFactor={6} style={{ pointerEvents: 'none' }}>
            <span data-testid="dimension-height" className="whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-semibold text-ink-900">
              {cm(height)} cm
            </span>
          </Html>
        </>
      )}
    </>
  );
}

/**
 * MOD-3 §2.2: the configurator's 3D view. One `useGLTF` per unique URL (`mobileGlb` first), cloned per member and placed at
 * the `layoutComposition` transform; the camera fits the group; a tap selects a member; a grey box of the nominal footprint
 * stands in while a model loads or when it is unmapped. Built from `ProductViewerCanvas`'s parts (dpr, OrbitControls,
 * ContactShadows, context-loss handling) and `ModularPresetCanvas`'s per-URL disposal (`useModelRegistry`).
 */
export default function ModularPreviewCanvas({ members, rect, selectedItemId, onSelect, dimensions, showHeight = false, onReady, onContextLost }: ModularPreviewCanvasProps) {
  const urls = useMemo(() => [...new Set(members.flatMap((m) => (m.glbUrl ? [m.glbUrl] : [])))], [members]);
  const register = useModelRegistry(urls);
  const signature = previewSignature(rect, members, showHeight);
  const margin = previewFitMargin(rect, members, showHeight);
  const selected = members.find((m) => m.itemId === selectedItemId);
  const lostListener = useRef<{ canvas: HTMLCanvasElement; handler: (event: Event) => void } | null>(null);
  const onLost = useRef(onContextLost);
  useEffect(() => {
    onLost.current = onContextLost;
  });
  // The context-loss listener lives as long as the canvas: removed on unmount.
  useEffect(
    () => () => {
      const current = lostListener.current;
      current?.canvas.removeEventListener('webglcontextlost', current.handler);
      lostListener.current = null;
    },
    [],
  );
  return (
    <Canvas
      dpr={[1, 1.5]}
      camera={{ position: [3, 2.4, 3.6], fov: 40 }}
      className="size-full"
      onPointerMissed={() => onSelect(null)}
      onCreated={({ gl }) => {
        const canvas = gl.domElement;
        const handler = (event: Event) => {
          event.preventDefault();
          onLost.current?.();
        };
        lostListener.current = { canvas, handler };
        canvas.addEventListener('webglcontextlost', handler);
        onReady?.();
      }}
    >
      <ambientLight intensity={1.1} />
      <directionalLight position={[3, 5, 4]} intensity={2} />
      <directionalLight position={[-4, 2, 1]} intensity={0.8} />
      <Bounds fit clip observe margin={margin}>
        <Refit signature={signature} />
        {members.map((m) => (
          <group
            key={m.itemId}
            name={m.itemId}
            position={[m.x, 0, m.z]}
            rotation={[0, m.rotationY, 0]}
            onClick={(e: { stopPropagation: () => void }) => {
              e.stopPropagation();
              onSelect(m.itemId);
            }}
          >
            {m.glbUrl ? (
              <MemberBoundary fallback={<GreyBox member={m} />}>
                <Suspense fallback={<GreyBox member={m} />}>
                  <GlbMember url={m.glbUrl} register={register} />
                </Suspense>
              </MemberBoundary>
            ) : (
              <GreyBox member={m} />
            )}
          </group>
        ))}
        {selected && <Line points={rectLine(selected.corners, 0.02)} color="#059669" lineWidth={3} />}
        {rect && dimensions && <Dimensions rect={rect} dimensions={dimensions} showHeight={showHeight} />}
      </Bounds>
      <ContactShadows position={[0, 0, 0]} opacity={0.35} scale={12} blur={2.4} far={3} />
      <OrbitControls makeDefault enablePan={false} minPolarAngle={0.2} maxPolarAngle={Math.PI / 2 - 0.05} minDistance={0.8} maxDistance={14} />
    </Canvas>
  );
}
