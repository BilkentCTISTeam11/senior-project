import { OrbitControls, Stage, useGLTF } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { X } from 'lucide-react';
import { Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  url: string;
  alt: string;
  onClose: () => void;
}

function Model({ url }: { url: string }) {
  const { scene } = useGLTF(url);
  return <primitive object={scene} />;
}

/** Full-screen GLB preview for the product page's "3D model available" badge (FR-CAT-03 / FR-AST-05). */
export function ModelViewer({ url, alt, onClose }: Props) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50"
    >
      <div className="relative min-h-0 flex-1">
        <Canvas shadows camera={{ position: [1.4, 1.1, 1.6], fov: 40 }}>
          <Suspense fallback={null}>
            <Stage environment="city" intensity={0.6} shadows="contact" adjustCamera={1.4}>
              <Model url={url} />
            </Stage>
          </Suspense>
          <OrbitControls makeDefault enablePan={false} minDistance={0.4} maxDistance={8} />
        </Canvas>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute right-4 top-4 flex size-11 items-center justify-center rounded-full bg-ink-900/80 hover:bg-ink-700"
        >
          <X className="size-5" />
        </button>
        <p className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink-900/80 px-3 py-1.5 text-xs">
          {t('catalog.modelViewerHint')}
        </p>
      </div>
    </div>
  );
}
