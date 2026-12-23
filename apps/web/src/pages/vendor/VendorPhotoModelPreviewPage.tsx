import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { postToHost } from '../../embed/host';
import { useHeldBlob } from '../../lib/heldBlob';
import { usePhotoModel } from '../../vendor/photoModel.api';

const ModelCanvas = lazy(() => import('../../components/catalog/ModelCanvas'));

/**
 * OC-37 §4: one version's model and nothing else, for the phone's model screen (`?v=<version id>`; without it the newest
 * version). It tells the app when the model stands on screen (`shown`) and when it cannot (`failed`: no such version, no
 * file, a failed read, a model that does not load, a lost WebGL context); the app shows the front render until and unless
 * it is shown. Nothing here is a sentence: the app says what the vendor needs to know.
 */
export function VendorPhotoModelPreviewPage() {
  const { id } = useParams<{ id: string }>();
  const [search] = useSearchParams();
  const { t } = useTranslation();
  const model = usePhotoModel(id, { watch: false });
  const wanted = search.get('v');
  const versions = model.data?.run?.versions ?? [];
  const version = wanted ? versions.find((item) => item.id === wanted) ?? null : versions[0] ?? null;
  const path = version?.glbApiPath ?? null;
  const held = useHeldBlob(`${version?.id ?? 'none'}:glb`, path);
  const [broken, setBroken] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const failed = broken || held.state === 'failed' || (model.data ? path === null : model.isError);
  const fail = useCallback(() => setBroken(true), []);

  useEffect(() => {
    if (failed) postToHost({ type: 'photoModelPreview', state: 'failed' });
  }, [failed]);

  // `ModelCanvas` draws its canvas at once and its model when parsed: "shown" is the first frame after `onReady`.
  const shown = useCallback(() => {
    const canvas = box.current?.querySelector('canvas');
    canvas?.addEventListener('webglcontextlost', fail, { once: true });
    requestAnimationFrame(() => postToHost({ type: 'photoModelPreview', state: 'shown' }));
  }, [fail]);

  return (
    <div ref={box} data-testid="photo-model-preview-page" className="fixed inset-0 touch-none overflow-hidden bg-ink-100">
      {!failed && held.url ? (
        <Suspense fallback={null}>
          <ModelCanvas key={held.url} url={held.url} onError={fail} onReady={shown} />
        </Suspense>
      ) : !failed ? (
        <p role="status" className="sr-only">{t('common.loading')}</p>
      ) : null}
    </div>
  );
}
