import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '../../api/client';
import { useMe } from '../../auth/auth.api';
import { UNREAD_VENDOR_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { consentTextUnreleased, PHOTO_CONSENT_MIN_VERSION, photoConsentAgain, photoConsentState, photoConsentText, useGrantPhotoConsent } from '../../vendor/photoConsent';
import {
  type PhotoModelRound, photoModelClosed, photoModelKey, photoSetKey, refreshConsentOn, storedPhotoPath, useCancelPhotoModel, usePhotoModel, usePhotoSet, useRefusedPhotoConsents, useSendSizeAnswer, useStartPhotoModel,
} from '../../vendor/photoModel.api';
import { useVendorProduct } from '../../vendor/products.api';
import { PhotoConsentStep } from './photoModel/PhotoConsentStep';
import { type ComparePhoto } from './photoModel/PhotoModelCompare';
import { correctionPriceOf } from './photoModel/PhotoModelCredits';
import { PhotoModelHistory } from './photoModel/PhotoModelHistory';
import { PhotoModelLimitsCard } from './photoModel/PhotoModelLimits';
import { PhotoModelRunCard } from './photoModel/PhotoModelRunCard';
import { PhotoModelSizeQuestion } from './photoModel/PhotoModelSizeQuestion';
import { isSizeQuestion, PhotoModelWorkbench } from './photoModel/PhotoModelWorkbench';
import { missingGroupNames, photoModelErrorText, usePhotoModelText, useRetryWait } from './photoModel/photoModelText';
import { PhotoSlotsCard, type PhotoSetUse } from './photoModel/PhotoSlotsCard';
import { ConfirmBox } from './photoModel/ConfirmBox';
import { draftInProgress, dropPhotoMarks, dropRenderMarks, emptyRound, refillFrom, type RoundDraft } from './photoModel/roundDraft';
import { useSentPhotos } from './photoModel/useSentPhotos';

/** OC-37: where `?go=` leads. */
const GO_SECTIONS = {
  accept: '[data-testid="accept-actions"]',
  correct: '[data-go="correct"]',
  answer: '[data-go="answer"]',
  start: '[data-go="start"]',
} as const;

const GO_ENDS = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * OC-10a part 11: the vendor's page for a product's model from photos: the photos by view, the consent for them, the
 * declared size, "Modelimi oluştur", the run's progress and the first model. Parts 12 and 13: the size question, the
 * rounds left, the compare view with marking and the correction form, answering the questions, and the history with
 * old beside new. Part 10: the accept step under the version shown (`PhotoModelAccept`), and the run in our team's
 * review (`run.inReview`), which stops corrections, answers, photo changes, cancel and another accept.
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
  // "Closed" only before anything was shown: a failed poll of a page on screen keeps it, with the refresh-failed line.
  const modelClosed = model.isError && !model.data && photoModelClosed(model.error);
  // The set is asked for only once the run's read has said that the feature is open for this vendor.
  const photoSet = usePhotoSet(id, model.data !== undefined && !modelClosed);
  // Either read may be the one that learns the feature was closed (the switch turned off between the two, a list change).
  // Review of f25b24c6 (m8): the set's closed answer does not replace a page that already shows a run; that page keeps
  // what it shows, and the set's card says its read failed.
  const closed = modelClosed || (photoSet.isError && photoSet.data === undefined && photoModelClosed(photoSet.error) && !model.data?.run);
  const me = useMe();
  const grant = useGrantPhotoConsent();
  // Grants the server refused on a write of this session: the account still lists them as active (see `refreshConsentOn`).
  const refused = useRefusedPhotoConsents();
  const start = useStartPhotoModel(id);
  const cancel = useCancelPhotoModel(id);
  // A 429 (per account) says how long to wait: the button stays disabled until then.
  const startWaiting = useRetryWait(start.error);
  const cancelWaiting = useRetryWait(cancel.error);
  // The server said so on a write (PHOTO_MODEL_CONSENT_TEXT_UNRELEASED): believed until the page is opened again.
  const [unreleased, setUnreleased] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState(false);
  const sizeAnswer = useSendSizeAnswer(id);
  // Parts 12 and 13: the version on screen (null: the newest) and the correction being written.
  const [shownId, setShownId] = useState<string | null>(null);
  const [search] = useSearchParams();
  const go = search.get('go');
  const [round, setRound] = useState<RoundDraft>(() => ({ ...emptyRound(), open: go === 'correct' }));
  const [pendingResend, setPendingResend] = useState<PhotoModelRound | null>(null);
  // OC-17 part A6: the revision box's sentence of a DETAILED run (one sentence, no marks), kept here like the round.
  const [revise, setRevise] = useState('');
  // A sentence written for one run is not carried into another (adjusted while rendering, as the marks below).
  const reviseRunId = model.data?.run?.id ?? null;
  const [reviseFor, setReviseFor] = useState(reviseRunId);
  if (reviseFor !== reviseRunId) {
    setReviseFor(reviseRunId);
    setRevise('');
  }
  const formRef = useRef<HTMLElement | null>(null);
  // OC-39: the history stands under the model: a version chosen there is brought into view.
  const versionRef = useRef<HTMLDivElement | null>(null);
  const sent = useSentPhotos(photoSet.data ?? null);
  // The version on screen, however it changed (chosen in the history, or a poll that brought a newer one while the
  // newest is shown): render marks drawn on another version leave the draft, and the form says so (review major 1).
  const listed = model.data?.run?.versions ?? [];
  const shownVersionId = (shownId ? listed.find((version) => version.id === shownId)?.id : null) ?? listed[0]?.id ?? null;
  // State adjusted while rendering (React's pattern for "reset on a changed input"), not in an effect.
  const [marksFor, setMarksFor] = useState(shownVersionId);
  if (marksFor !== shownVersionId) {
    setMarksFor(shownVersionId);
    setRound((current) => dropRenderMarks(current, shownVersionId));
  }
  // The same for the photo set (review of f25b24c6, m1): a photo mark names a photo of the set it was drawn on. Only a
  // read that answered counts (a set read that failed keeps the last one), so a pending or failed read drops nothing.
  const pageSetId = photoSet.data === undefined ? undefined : photoSet.data?.id ?? null;
  const [photoMarksFor, setPhotoMarksFor] = useState(pageSetId);
  if (pageSetId !== undefined && photoMarksFor !== pageSetId) {
    setPhotoMarksFor(pageSetId);
    setRound((current) => dropPhotoMarks(current, pageSetId));
  }

  // OC-37 §4: the phone opens this page at one section (`?go=`), the correction form (FAST) already open. Only once everything
  // above it has been read; what still grows there (thumbnails) moves the page along until the vendor touches it. An unknown
  // word, or a section the run has not got, leaves the page at its top.
  const settled = model.data !== undefined && !photoSet.isPending && !me.isPending && !product.isPending;
  useEffect(() => {
    if (!settled || !go || !Object.hasOwn(GO_SECTIONS, go)) return;
    const section = document.querySelector<HTMLElement>(GO_SECTIONS[go as keyof typeof GO_SECTIONS]);
    if (!section) return;
    const hold = () => section.scrollIntoView?.({ block: 'start' });
    hold();
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(hold);
    sizes?.observe(document.body);
    const stop = () => {
      sizes?.disconnect();
      clearTimeout(timer);
      for (const event of GO_ENDS) window.removeEventListener(event, stop);
    };
    const timer = setTimeout(stop, 5_000);
    for (const event of GO_ENDS) window.addEventListener(event, stop, { passive: true });
    return stop;
  }, [settled, go]);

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
  // A vendor the feature is not open for never reads its name (as `PhotoModelLink`): the product, and one sentence.
  if (closed)
    return (
      <section className="space-y-4" data-testid="photo-model-closed">
        {product.data && <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink-950 sm:text-[30px]">{product.data.name}</h1>}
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
  const known = photoConsentState(me.data, consentText !== null, refused);
  // The grant answered, but with the grant the server had already refused (it wrote no new one): saying "granted" would
  // be false, and asking again would only repeat it.
  const notRenewed = grant.isSuccess && grant.data?.created === false && refused.includes(grant.data.grantedAt);
  const consent = unreleased && known !== 'granted' ? 'unreleased' : known;
  // "Not available yet" hides the ways to upload and to start; a run that exists is still shown.
  const available = consent === 'granted' || consent === 'ask';
  const { width, depth, height } = product.data;
  const sized = positive(width) && positive(depth) && positive(height);
  const cm = (metres: number) => (Math.round(metres * 1000) / 10).toLocaleString(i18n.language);
  // Part 9: an idle run takes added photos as a round, when it can take a round at all.
  // Part 10: an accepted model in our team's review keeps the set as it is (no append, no replace).
  const use: PhotoSetUse =
    !run || !run.canCancel
      ? null
      : run.inReview
        ? 'IN_REVIEW'
        : run.status === 'WORKING' || run.status === 'WAITING_BUDGET' || run.status === 'WAITING_ANSWER'
          ? 'WORKING'
          : state.limits?.canCorrect
            ? 'ROUND'
            : 'CLOSED';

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
  const shown = (shownId ? run?.versions.find((version) => version.id === shownId) : null) ?? newest;
  const show = (versionId: string | null) => {
    const next = versionId === newest?.id ? null : versionId;
    if (next === shownId) return;
    // Render marks of another version are dropped by the effect above once this version is on screen.
    setShownId(next);
  };
  const detailed = run?.engine === 'DETAILED';
  const refill = (failed: PhotoModelRound) => {
    setPendingResend(null);
    if (detailed) {
      // OC-17 part A6: a failed revision's sentence goes back into the revision box, on the version it was based on.
      const base = run?.versions.find((version) => version.id === failed.baseVersionId && version.renders.length > 0) ?? newest;
      if (!base) return;
      setShownId(base.id === newest?.id ? null : base.id);
      setRevise(failed.points[0]?.text ?? '');
      setTimeout(() => formRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 0);
      return;
    }
    // The round goes on from its own base when that version can still be looked at; otherwise from the newest.
    const base = run?.versions.find((version) => version.id === failed.baseVersionId && version.renders.length > 0) ?? newest;
    if (!base) return;
    setShownId(base.id === newest?.id ? null : base.id);
    // A layer the API no longer offers is not put back (review minor): the vendor chooses again.
    setRound(refillFrom(failed.points, failed.layer, base.id, state.limits?.layers ?? [], set?.id ?? null));
    setTimeout(() => formRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 0);
  };
  // A draft in progress is not overwritten without asking (review minor).
  const resend = (failed: PhotoModelRound) => ((detailed ? revise.trim() !== '' : draftInProgress(round)) ? setPendingResend(failed) : refill(failed));
  // The file this page uploaded first; else the stored photo, fetched by the compare view only while it is shown.
  const photos: ComparePhoto[] = (set?.photos ?? []).map((photo) => ({
    index: photo.index, slot: photo.slot, url: sent.urlOf(photo.index), storedPath: storedPhotoPath(product.data.id, photo.index), identity: `${set!.id}:${photo.index}`,
  }));
  const sizeQuestion = run?.status === 'WAITING_ANSWER' ? run.questions.find(isSizeQuestion) ?? null : null;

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
          // Another text (a language switch, a new version) is another agreement: the tick does not carry over (review minor).
          key={consentText?.sha256 ?? 'no-text'}
          state={consent}
          consent={consentText}
          again={photoConsentAgain(me.data, refused)}
          busy={grant.isPending}
          error={
            notRenewed
              // OC-00 rule 29: `consent.notRenewed` waited for the owner's reading; released 2026-11-16 (rule 31, `unreadSentences.ts`).
              ? UNREAD_VENDOR_SENTENCES_RELEASED ? text('consent.notRenewed') : t('common.error')
              : grant.isError && !consentTextUnreleased(grant.error)
                ? photoModelErrorText(text, i18n.language, grant.error)
                : null
          }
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
            // OC-17 (spec §9): a DETAILED run takes no added photos (409 PHOTO_MODEL_ENGINE_NO_APPEND); replacing stays.
            appendHidden={Boolean(run?.canCancel) && detailed}
            hasRun={Boolean(run?.canCancel)}
            onUploaded={refresh}
            onConsentUnreleased={() => setUnreleased(true)}
            onPendingChange={setPendingPhotos}
            onSent={sent.onSent}
            onFailure={(error) => refreshConsentOn(queryClient, error)}
            roundsLeft={state.limits?.roundsLeft ?? null}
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
        <div data-go="start" className="scroll-mt-4"><PhotoModelRunCard
          // What cannot be started is not offered: without the consent text there is no start, only the run that exists.
          state={available ? state : { ...state, canStart: false }}
          // What the run card may say about a turned-down model (review of f25b24c6, M1): only a set read that answered.
          photos={photoSet.data === undefined ? 'unknown' : set ? 'live' : 'gone'}
          needs={needs}
          starting={start.isPending}
          startWaiting={startWaiting}
          cancelWaiting={cancelWaiting}
          startError={start.isError && !consentTextUnreleased(start.error) ? photoModelErrorText(text, i18n.language, start.error) : null}
          onStart={(engine, hint) => start.mutate(hint ? { engine, hint } : engine, { onError: failed })}
          cancelling={cancel.isPending}
          // A cancel's refusals have their own sentences (the API's cancel answers 409 PHOTO_MODEL_RUN_ENDING and IN_REVIEW).
          cancelError={cancel.isError ? photoModelErrorText(text, i18n.language, cancel.error, 'cancel') : null}
          onCancel={() => cancel.mutate(undefined, { onSuccess: () => start.reset() })}
        /></div>
      )}

      {sizeQuestion && <div data-go="answer"><PhotoModelSizeQuestion key={sizeQuestion.id} question={sizeQuestion} onSend={(input) => sizeAnswer.mutateAsync(input)} /></div>}

      {run && state.limits && (run.canCancel || run.versions.length > 0) && <PhotoModelLimitsCard limits={state.limits} run={run} />}

      {/* The version on screen of a live run, with the compare view, corrections and answers. */}
      {run?.canCancel && shown && (
        <div ref={versionRef} tabIndex={-1} className="scroll-mt-20 outline-none">
          <PhotoModelWorkbench
            productId={product.data.id}
            run={run}
            limits={state.limits}
            version={shown}
            isNewest={shown.id === newest?.id}
            photos={photos}
            photoSetId={set?.id ?? null}
            round={round}
            onRound={setRound}
            onBackToNewest={() => show(null)}
            formRef={formRef}
            revise={revise}
            onRevise={setRevise}
            credit={correctionPriceOf(state.credits)}
          />
        </div>
      )}
      {pendingResend && (
        <ConfirmBox
          testId="resend-confirm"
          label={text('history.resend')}
          message={text('history.resendWarn')}
          confirm={text('history.resendConfirm')}
          keep={text('history.resendKeep')}
          onConfirm={() => refill(pendingResend)}
          onKeep={() => setPendingResend(null)}
        />
      )}
      {/* An ended run's files are deleted: its outcome is shown above, and its records stay in the history below. */}
      {run && <PhotoModelHistory run={run} shownVersionId={shown?.id ?? null} onShow={(versionId) => { show(versionId); setTimeout(() => { versionRef.current?.focus({ preventScroll: true }); versionRef.current?.scrollIntoView?.({ block: 'start' }); }, 0); }} canResend={state.limits?.canCorrect === true && !run.inReview} onResend={resend} />}
    </section>
  );
}
