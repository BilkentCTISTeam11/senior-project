import { ArrowLeft } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '../../api/client';
import { useMe } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { consentTextUnreleased, PHOTO_CONSENT_MIN_VERSION, photoConsentState, photoConsentText, useGrantPhotoConsent } from '../../vendor/photoConsent';
import { photoModelClosed, photoModelKey, photoSetKey, useCancelPhotoModel, usePhotoModel, usePhotoSet, useStartPhotoModel } from '../../vendor/photoModel.api';
import { useVendorProduct } from '../../vendor/products.api';
import { PhotoConsentStep } from './photoModel/PhotoConsentStep';
import { PhotoModelRunCard } from './photoModel/PhotoModelRunCard';
import { PhotoModelVersionCard } from './photoModel/PhotoModelVersionCard';
import { missingGroupNames, photoModelErrorText, usePhotoModelText, useRetryWait } from './photoModel/photoModelText';
import { PhotoSlotsCard, type PhotoSetUse } from './photoModel/PhotoSlotsCard';

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * OC-10a part 11: the vendor's page for a product's model from photos: the photos by view, the consent for them, the
 * declared size, "Modelimi oluştur", the run's progress and the first model. Corrections, answers, history and
 * accepting are parts 12 and 13 (`PhotoModelVersionCard` has their seam).
 *
 * The route is open only for vendors the server allows (owner): a 403 PHOTO_MODEL_NOT_OPEN or a 503 of the run's read
 * hides everything here behind one sentence, and the links to this page are not shown at all (`PhotoModelLink`).
 * Every text is read through `usePhotoModelText`, so a missing text never prints a key, and every failed request says
 * what happened (OC-00 rule 19).
 */
export function VendorPhotoModelPage() {
  const { id } = useParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const text = usePhotoModelText();
  const queryClient = useQueryClient();
  const product = useVendorProduct(id);
  const model = usePhotoModel(id);
  const modelClosed = model.isError && photoModelClosed(model.error);
  // The set is asked for only once the run's read has said that the feature is open for this vendor.
  const photoSet = usePhotoSet(id, model.data !== undefined && !modelClosed);
  // Either read may be the one that learns the feature was closed (the switch turned off between the two, a list change).
  const closed = modelClosed || (photoSet.isError && photoModelClosed(photoSet.error));
  const me = useMe();
  const grant = useGrantPhotoConsent();
  const start = useStartPhotoModel(id);
  const cancel = useCancelPhotoModel(id);
  // A 429 (per account) says how long to wait: the button stays disabled until then.
  const startWaiting = useRetryWait(start.error);
  const cancelWaiting = useRetryWait(cancel.error);
  // The server said so on a write (PHOTO_MODEL_CONSENT_TEXT_UNRELEASED): believed until the page is opened again.
  const [unreleased, setUnreleased] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState(false);

  const refresh = useCallback(() => {
    if (!id) return;
    void queryClient.invalidateQueries({ queryKey: photoSetKey(id) });
    void queryClient.invalidateQueries({ queryKey: photoModelKey(id) });
  }, [id, queryClient]);

  const title = text('title');
  const header = (
    <div>
      {product.data && (
        <Link to={`/vendor/products/${product.data.id}/model`} className="mb-1 inline-flex min-h-11 items-center gap-1 text-sm text-ink-500 hover:text-ink-950">
          <ArrowLeft className="size-4" aria-hidden />
          {product.data.name}
        </Link>
      )}
      <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink-950 sm:text-[30px]">{title}</h1>
      <p className="text-sm text-ink-500">{text('subtitle')}</p>
    </div>
  );

  if (product.isPending || (model.isPending && !closed))
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  if (closed)
    return (
      <section className="space-y-4" data-testid="photo-model-closed">
        {header}
        <p role="status" className="rounded-[14px] border border-ink-200 bg-white p-4 text-sm text-ink-700">
          {text('closed')}
        </p>
      </section>
    );
  // Only a read that never succeeded replaces the page: a failed poll leaves it as it was, with a line.
  if (!product.data || !model.data)
    return (
      <div className="space-y-3" role="alert">
        <Alert tone="danger">{model.isError ? photoModelErrorText(text, i18n.language, model.error) : t('common.error')}</Alert>
        <Button variant="secondary" size="sm" className="min-h-11" onClick={() => void (product.data ? model.refetch() : product.refetch())}>
          {t('common.retry')}
        </Button>
      </div>
    );

  const state = model.data;
  const run = state.run;
  const set = photoSet.data ?? null;
  const policy = me.data?.objectCaptureConsent;
  const consentText = policy && policy.latest >= PHOTO_CONSENT_MIN_VERSION ? photoConsentText(policy.latest, i18n.language) : null;
  const known = photoConsentState(me.data, consentText !== null);
  const consent = unreleased && known !== 'granted' ? 'unreleased' : known;
  // "Not available yet" hides the ways to upload and to start; a run that exists is still shown.
  const available = consent === 'granted' || consent === 'ask';
  const { width, depth, height } = product.data;
  const sized = positive(width) && positive(depth) && positive(height);
  const cm = (metres: number) => (Math.round(metres * 1000) / 10).toLocaleString(i18n.language);
  const use: PhotoSetUse = !run || !run.canCancel ? null : run.status === 'WORKING' || run.status === 'WAITING_BUDGET' ? 'WORKING' : 'IN_USE';

  const needs: string[] = [];
  const need = (sentence: string | null) => {
    if (sentence) needs.push(sentence);
  };
  if (photoSet.isPending || (photoSet.isError && !photoSet.data)) need(text('start.need.photosUnknown'));
  else if (!set) need(text('start.need.photos'));
  else if (set.missing.length > 0) need(text('start.need.slots', { slots: missingGroupNames(text, set.missing) }));
  if (pendingPhotos) need(text('start.need.pending'));
  if (consent !== 'granted') need(text('start.need.consent'));
  if (!sized) need(text('start.need.size'));

  const failed = (error: unknown) => {
    if (consentTextUnreleased(error)) setUnreleased(true);
    // The page's picture was old (no set, a view missing, a run of another member): read both again.
    if (isApiError(error) && error.statusCode === 409) refresh();
  };
  const newest = run?.versions[0] ?? null;

  return (
    <section className="space-y-4" data-testid="photo-model-page">
      {header}
      {model.isError && <Alert tone="warning">{text('refreshFailed')}</Alert>}

      {me.isError && !me.data ? (
        <div className="space-y-2" role="alert">
          <Alert tone="danger">{text('consent.loadFailed')}</Alert>
          <Button variant="secondary" size="sm" className="min-h-11" onClick={() => void me.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : (
        <PhotoConsentStep
          state={consent}
          consent={consentText}
          busy={grant.isPending}
          error={grant.isError && !consentTextUnreleased(grant.error) ? photoModelErrorText(text, i18n.language, grant.error) : null}
          onGrant={(shown) => grant.mutate(shown, { onError: failed })}
        />
      )}

      {available &&
        (photoSet.isError && !photoSet.data ? (
          <div className="space-y-2" role="alert">
            <Alert tone="danger">{photoModelErrorText(text, i18n.language, photoSet.error)}</Alert>
            <Button variant="secondary" size="sm" className="min-h-11" onClick={() => void photoSet.refetch()}>
              {t('common.retry')}
            </Button>
          </div>
        ) : photoSet.isPending ? (
          <p className="text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : (
          <PhotoSlotsCard
            productId={product.data.id}
            photoSet={set}
            consentGranted={consent === 'granted'}
            use={use}
            hasRun={Boolean(run?.canCancel)}
            onUploaded={refresh}
            onConsentUnreleased={() => setUnreleased(true)}
            onPendingChange={setPendingPhotos}
          />
        ))}

      <section aria-label={text('size.title') ?? undefined} data-testid="photo-model-size" className="space-y-2 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
        <h2 className="text-lg font-semibold text-ink-950">{text('size.title')}</h2>
        {sized ? (
          <>
            <p className="text-sm text-ink-950">{text('size.value', { width: cm(width), depth: cm(depth), height: cm(height) })}</p>
            <p className="text-xs text-ink-500">{text('size.note')}</p>
          </>
        ) : (
          <p className="text-sm text-ink-950">{text('size.missing')}</p>
        )}
        <Link to={`/vendor/products/${product.data.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-emerald-600 hover:underline">
          {text('size.edit')}
        </Link>
      </section>

      {(available || run) && (
        <PhotoModelRunCard
          // What cannot be started is not offered: without the consent text there is no start, only the run that exists.
          state={available ? state : { ...state, canStart: false }}
          needs={needs}
          starting={start.isPending}
          startWaiting={startWaiting}
          cancelWaiting={cancelWaiting}
          startError={start.isError && !consentTextUnreleased(start.error) ? photoModelErrorText(text, i18n.language, start.error) : null}
          onStart={() => start.mutate(undefined, { onError: failed })}
          cancelling={cancel.isPending}
          cancelError={cancel.isError ? photoModelErrorText(text, i18n.language, cancel.error) : null}
          onCancel={() => cancel.mutate(undefined, { onSuccess: () => start.reset() })}
        />
      )}

      {/* The newest version of a live run. An ended run's files are deleted, so only its outcome is shown above. */}
      {run?.canCancel && newest && <PhotoModelVersionCard key={newest.id} version={newest} questions={run.questions} />}
    </section>
  );
}
