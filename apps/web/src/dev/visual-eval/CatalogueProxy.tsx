import { useGLTF } from '@react-three/drei';
import { Component, Suspense, useEffect, useMemo, type ReactNode } from 'react';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { Box3, Vector3, type Mesh } from 'three';
import { catalogueUrlForBrowser } from '../../lib/localCatalogueAssets';

type State = 'loaded' | 'fallback';
interface ProxyProps {
  id: string;
  url: string;
  size: [number, number, number];
  fallback: ReactNode;
}
function report(id: string, state: State) {
  if (window.__visualEval?.models) window.__visualEval.models[id] = state;
}
function Fallback({ id, children }: { id: string; children: ReactNode }) {
  useEffect(() => report(id, 'fallback'), [id]);
  return children;
}
class ProxyBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
function Model({ id, url, size: [width, height, depth] }: Pick<ProxyProps, 'id' | 'url' | 'size'>) {
  const { scene } = useGLTF(catalogueUrlForBrowser(url));
  const model = useMemo(() => {
    const object = clone(scene);
    const bounds = new Box3().setFromObject(object);
    const dims = bounds.getSize(new Vector3());
    if (bounds.isEmpty() || [dims.x, dims.y, dims.z].some((d) => !Number.isFinite(d) || d <= 0)) {
      throw new Error('Catalogue proxy has no usable geometry');
    }
    const centre = bounds.getCenter(new Vector3());
    object.traverse((node) => {
      if ((node as Mesh).isMesh) { node.castShadow = true; node.receiveShadow = true; }
    });
    return { object, offset: [-centre.x, -bounds.min.y, -centre.z] as const, scale: [width / dims.x, height / dims.y, depth / dims.z] as const };
  }, [scene, width, height, depth]);
  useEffect(() => report(id, 'loaded'), [id, model]);
  return <group scale={model.scale}><group position={model.offset}><primitive object={model.object} dispose={null} /></group></group>;
}

/** Synthetic study SKU visual proxy. Fit the image mesh to the frozen fixture dimensions, never the scene to an actual SKU. */
export function CatalogueProxy({ fallback, ...model }: ProxyProps) {
  const unavailable = <Fallback id={model.id}>{fallback}</Fallback>;
  return <ProxyBoundary fallback={unavailable}><Suspense fallback={fallback}><Model {...model} /></Suspense></ProxyBoundary>;
}
