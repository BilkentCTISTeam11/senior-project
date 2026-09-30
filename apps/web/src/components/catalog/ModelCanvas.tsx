import { Bounds, OrbitControls, Stage, useGLTF } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { Suspense, useMemo } from 'react';
import { type Mesh, MeshBasicMaterial, type Object3D } from 'three';

function Model({ url, wireframe }: { url: string; wireframe: boolean }) {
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
  return <primitive object={object} />;
}

/** Inline GLB preview with orbit controls and an optional wireframe (V26 "döndür / tel kafes"). */
export default function ModelCanvas({
  url,
  wireframe = false,
}: {
  url: string;
  wireframe?: boolean;
}) {
  return (
    <Canvas shadows camera={{ position: [1.4, 1.1, 1.6], fov: 40 }} className="size-full">
      <Suspense fallback={null}>
        <Stage environment="city" intensity={0.6} shadows="contact" adjustCamera={1.4}>
          <Bounds fit clip observe margin={1.2}>
            <Model url={url} wireframe={wireframe} />
          </Bounds>
        </Stage>
      </Suspense>
      <OrbitControls makeDefault enablePan={false} minDistance={0.4} maxDistance={8} />
    </Canvas>
  );
}
