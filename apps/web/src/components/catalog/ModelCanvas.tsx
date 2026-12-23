import { Bounds, OrbitControls, Stage, useGLTF } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { Component, type ReactNode, Suspense, useEffect, useMemo } from 'react';
import { type Mesh, MeshBasicMaterial, type Object3D } from 'three';

function Model({ url, wireframe, onReady }: { url: string; wireframe: boolean; onReady?: () => void }) {
  const { scene } = useGLTF(url);
  // Clone so toggling the wireframe never mutates the cached model.
  const object = useMemo(() => {
    const clone: Object3D = scene.clone(true);
    if (wireframe) {
      clone.traverse((child) => {
        const mesh = child as Mesh;
        if (mesh.isMesh)
          mesh.material = new MeshBasicMaterial({ color: '#5b7f5e', wireframe: true });
      });
    }
    return clone;
  }, [scene, wireframe]);
  // Runs once everything the stage waits for (the model, its light) has loaded.
  useEffect(() => onReady?.(), [onReady]);
  return <primitive object={object} />;
}

/**
 * Reports a failed model load to the caller instead of letting it reach the page. The failed entry is dropped from the
 * loader cache, which would otherwise answer the same URL with the same error for the rest of the session.
 */
class LoadBoundary extends Component<{ url: string; onError: (error: unknown) => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    useGLTF.clear(this.props.url);
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Inline GLB preview with orbit controls and an optional wireframe (V26 "döndür / tel kafes"). With `onError` a model
 * that cannot be loaded (for example an expired signed link) is reported once and the canvas stays empty; without it
 * the error propagates as before.
 */
export default function ModelCanvas({
  url,
  wireframe = false,
  onError,
  onReady,
}: {
  url: string;
  wireframe?: boolean;
  onError?: (error: unknown) => void;
  /** The model stands in the scene (OC-37: the phone takes its picture away). */
  onReady?: () => void;
}) {
  const stage = (
    <Stage environment="city" intensity={0.6} shadows="contact" adjustCamera={1.4}>
      <Bounds fit clip observe margin={1.2}>
        <Model url={url} wireframe={wireframe} onReady={onReady} />
      </Bounds>
    </Stage>
  );
  return <BlobCacheRelease url={url}>{canvas(stage, url, onError)}</BlobCacheRelease>;
}

/**
 * OC-10a (review minor): an object URL (`blob:`) is revoked by its holder when the preview goes; drei's loader cache would
 * keep the parsed scene under that dead URL for the rest of the session. It is cleared when the canvas leaves the URL.
 */
function BlobCacheRelease({ url, children }: { url: string; children: ReactNode }) {
  useEffect(() => () => {
    if (url.startsWith('blob:')) useGLTF.clear(url);
  }, [url]);
  return <>{children}</>;
}

function canvas(stage: ReactNode, url: string, onError?: (error: unknown) => void) {
  return (
    <Canvas shadows camera={{ position: [1.4, 1.1, 1.6], fov: 40 }} className="size-full">
      <Suspense fallback={null}>
        {onError ? (
          <LoadBoundary key={url} url={url} onError={onError}>
            {stage}
          </LoadBoundary>
        ) : (
          stage
        )}
      </Suspense>
      <OrbitControls makeDefault enablePan={false} minDistance={0.4} maxDistance={8} />
    </Canvas>
  );
}
