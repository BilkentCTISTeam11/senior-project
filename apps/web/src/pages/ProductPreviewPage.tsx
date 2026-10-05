import { useQuery } from '@tanstack/react-query';
import { Canvas, useFrame } from '@react-three/fiber';
import { Bounds, ContactShadows, OrbitControls, useBounds, useGLTF } from '@react-three/drei';
import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Box3, Vector3 } from 'three';
import { isEmbedded, postToHost } from '../embed/host';

export interface PreviewProduct {
  width: number;
  depth: number;
  height: number;
  asset: { glbUrl: string | null; mobileGlbUrl?: string | null } | null;
}

export function previewAssetUrl(product: PreviewProduct, appHost: boolean): string | null {
  return (
    (appHost ? product.asset?.mobileGlbUrl || product.asset?.glbUrl : product.asset?.glbUrl) ?? null
  );
}

export function LoadingBox({ product }: { product: PreviewProduct }) {
  return (
    <mesh name="loading-box" position={[0, product.height / 2, 0]}>
      <boxGeometry args={[product.width, product.height, product.depth]} />
      <meshBasicMaterial color="#83958b" wireframe />
    </mesh>
  );
}

function ProductModel({
  url,
  product,
  onReady,
}: {
  url: string;
  product: PreviewProduct;
  onReady: () => void;
}) {
  // Meshopt is bundled by drei; no remote environment or decoder request is needed.
  const gltf = useGLTF(url, false, true);
  const bounds = useBounds();
  const model = useMemo(() => {
    const scene = gltf.scene.clone(true);
    const box = new Box3().setFromObject(scene);
    const size = box.getSize(new Vector3());
    const actual = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(actual) || actual <= 0) throw new Error('Empty model');
    scene.scale.multiplyScalar(Math.max(product.width, product.depth, product.height) / actual);
    box.setFromObject(scene);
    const center = box.getCenter(new Vector3());
    scene.position.sub(new Vector3(center.x, box.min.y, center.z));
    scene.updateMatrixWorld(true);
    return scene;
  }, [gltf.scene, product.width, product.depth, product.height]);
  useLayoutEffect(() => {
    bounds.refresh(model).reset().clip().fit();
  }, [bounds, model]);
  const announced = useRef(false);
  useFrame(() => {
    if (!announced.current) {
      announced.current = true;
      onReady();
    }
  });
  // Cached GLTF geometry/materials belong to useGLTF, not to this mounted clone.
  return <primitive object={model} dispose={null} />;
}

class ViewerBoundary extends Component<
  { children: ReactNode; onError: () => void },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function ProductPreviewPage() {
  const { slug } = useParams();
  return <PreviewContent key={slug} slug={slug} />;
}

function PreviewContent({ slug }: { slug?: string }) {
  const { t, i18n } = useTranslation();
  useEffect(() => {
    const lng = new URLSearchParams(window.location.search).get('lng');
    if (lng === 'tr' || lng === 'en') void i18n.changeLanguage(lng);
  }, [i18n]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const product = useQuery({
    queryKey: ['product-preview', slug],
    queryFn: async ({ signal }): Promise<PreviewProduct> => {
      const response = await fetch(`/api/v1/products/${encodeURIComponent(slug ?? '')}`, {
        signal,
        credentials: 'omit',
      });
      if (!response.ok) throw new Error('Product unavailable');
      return response.json() as Promise<PreviewProduct>;
    },
    retry: false,
  });
  const onReady = useCallback(() => {
    setReady(true);
    if (isEmbedded()) postToHost({ type: 'ready' });
  }, []);
  const onError = useCallback(() => setLoadError(true), []);
  const p = product.data;
  const url = p
    ? previewAssetUrl(
        p,
        new URLSearchParams(window.location.search).get('host') === 'app' || isEmbedded(),
      )
    : null;
  const failed =
    loadError ||
    product.isError ||
    (!!p && (!url || [p.width, p.depth, p.height].some((n) => !Number.isFinite(n) || n <= 0)));
  useEffect(() => {
    if (failed && isEmbedded()) postToHost({ type: 'error', message: t('productPreview.error') });
  }, [failed, t]);
  const extent = p ? Math.max(p.width, p.depth, p.height) : 1;

  return (
    <main
      data-testid="product-preview"
      data-state={failed ? 'error' : ready ? 'ready' : 'loading'}
      style={{
        position: 'fixed',
        inset: 0,
        background: '#f2f3ef',
        color: '#24362d',
        touchAction: 'none',
      }}
    >
      {failed ? (
        <div
          role="alert"
          data-testid="product-preview-error"
          style={{ height: '100%', display: 'grid', placeItems: 'center', padding: 24 }}
        >
          {t('productPreview.error')}
        </div>
      ) : (
        <>
          {p && url && (
            <ViewerBoundary key={`${slug}:${url}`} onError={onError}>
              <Canvas
                dpr={[1, 1.5]}
                camera={{ position: [extent * 2, extent * 1.5, extent * 2], fov: 45 }}
                onCreated={({ gl }) => {
                  gl.domElement.addEventListener('webglcontextlost', onError, { once: true });
                }}
              >
                <ambientLight intensity={0.6} />
                <directionalLight position={[3, 5, 4]} intensity={2} />
                <directionalLight position={[-4, 2, 1]} intensity={0.8} />
                <directionalLight position={[1, 3, -4]} intensity={1.2} />
                <OrbitControls
                  makeDefault
                  enableDamping
                  enablePan={false}
                  minPolarAngle={0.1}
                  maxPolarAngle={Math.PI / 2 - 0.05}
                  minDistance={extent * 0.7}
                  maxDistance={extent * 8}
                />
                <Bounds fit clip observe margin={1.3} maxDuration={0.3}>
                  <Suspense fallback={<LoadingBox product={p} />}>
                    <ProductModel url={url} product={p} onReady={onReady} />
                  </Suspense>
                </Bounds>
                <ContactShadows
                  position={[0, -0.001, 0]}
                  opacity={0.35}
                  scale={extent * 4}
                  blur={2.5}
                  far={extent * 2}
                  resolution={256}
                />
              </Canvas>
            </ViewerBoundary>
          )}
          {!ready && (
            <div
              role="status"
              data-testid="product-preview-loading"
              style={{
                position: 'absolute',
                top: 24,
                width: '100%',
                textAlign: 'center',
                pointerEvents: 'none',
              }}
            >
              {t('productPreview.loading')}
            </div>
          )}
          {p && (
            <div
              style={{
                position: 'absolute',
                bottom: 24,
                width: '100%',
                textAlign: 'center',
                pointerEvents: 'none',
              }}
              aria-label={t('productPreview.dimensions')}
            >
              {Math.round(p.width * 100)} × {Math.round(p.depth * 100)} ×{' '}
              {Math.round(p.height * 100)} cm
            </div>
          )}
        </>
      )}
    </main>
  );
}
