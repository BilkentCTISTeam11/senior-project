import {
  capturePhotoSlotHintKey, captureRouteKey, captureScanBlockerKey, type CaptureAdvice, type CaptureScanBlocker,
} from '@keyif/scene-schema';
import { Redirect, router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, Text, View } from 'react-native';
import { ConsentCard } from '../legal/ConsentCard';
import { useSession } from '../auth/session';
import { queryClient } from '../api/queryClient';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { colors, spacing, typography } from '../theme';
import { ErrorText } from '../ui/ErrorText';
import { AppBar, Button, Card, Field, Screen, Spinner } from '../ui';
import { useVendorMe } from '../vendor/vendor.api';
import { ScanAdviceCard, useAdviceEntries } from './AdviceCard';
import { sameGrant, useObjectCaptureConsent } from './consent';
import { evidenceIdle, evidenceInFlight, flushEvidence } from './evidenceUpload';
import {
  OBJECT_CAPTURE_MAX_AGE_DAYS, cancelReconstruction, discardObjectCapture, getObjectCaptureSupport, listObjectCaptures,
  objectCaptureErrorMessage, reconstructObject, reconstructObjectWithEvidence, removeObjectCaptureEvidence,
  startObjectCapture, useObjectReconstructionProgress,
  type ObjectCaptureMeta, type ObjectReconstructionResult, type StoredObjectCapture,
} from './objectCapture';
import { canResumeCapture, canScanVendorProduct, objectCaptureScanEnabled, currentModelState, isScanId, isScannableProduct, listedSizeCm, type ScanProduct } from './model';
import { readProductLeaveAdvice } from './leaveAdvice';
import { phonePhotosEnabled, takePhonePhoto, type PhonePhoto } from './photos';
import { loadScanWarning, PRECHECK_MAX_PHOTOS, runPrecheck, type PrecheckAnswer } from './precheck.api';
import { useScanProducts } from './products.api';
import { ScanProgress } from './Progress';
import { captureFactsOf, posesBuildEnabled } from './captureFacts';
import { recoverSentUpload, UploadUncertainError, uploadErrorMessage, uploadObjectCapture, type UploadInput } from './upload';
import { discardSavedCapture, readUncertainUpload, readUploadReceipt, type UploadReceipt } from './uploadReceipts';

/** Whole days until the native retention rule deletes a capture made at `createdAt` (at least one). */
export function daysLeft(createdAt: string, now = Date.now()): number {
  const made = Date.parse(createdAt);
  if (!Number.isFinite(made)) return OBJECT_CAPTURE_MAX_AGE_DAYS;
  return Math.min(OBJECT_CAPTURE_MAX_AGE_DAYS, Math.max(1, Math.ceil((made + OBJECT_CAPTURE_MAX_AGE_DAYS * 86_400_000 - now) / 86_400_000)));
}

type Step = 'loading' | 'loadError' | 'resume' | 'picker' | 'precheck' | 'scanWarning' | 'tips' | 'capturing' | 'reconstructing' | 'reviewLoading' | 'review' | 'uploading' | 'accepted' | 'uncertain';
type Flow = { step: Step; startedAt?: number; assetId?: string; meta?: ObjectCaptureMeta; captureId?: string; model?: ObjectReconstructionResult;
  /** `scanWarning`: the stored pre-check's scan blockers this build knows. `precheck`: the same, kept for going on without a new check. */
  blockers?: CaptureScanBlocker[];
  /** `precheck` only: the stored pre-check asks "scan anyway". */
  warned?: boolean };
type PrecheckRun = { photos: PhonePhoto[]; state: 'idle' | 'taking' | 'checking' | 'failed'; answer: PrecheckAnswer | null };
const NO_PRECHECK: PrecheckRun = { photos: [], state: 'idle', answer: null };

export function ObjectCaptureScanScreen() {
  const { t } = useTranslation();
  const principal = useSession((state) => state.principal);
  const vendor = useVendorMe();
  // Optional: opened for one product (vendor panel "3D tara"). Not a uuid = ignored (the picker as usual).
  const { productId: productParam } = useLocalSearchParams<{ productId?: string | string[] }>();
  const requested = Array.isArray(productParam) ? productParam[0] : productParam;
  const productId = requested && isScanId(requested) ? requested.toLowerCase() : undefined;
  const supported = Platform.OS === 'ios' && getObjectCaptureSupport() === 'supported';
  if (principal?.role !== 'VENDOR_USER' || !supported) return <Redirect href="/" />;
  // OC-19: a deep link while the scan is off goes home at once (no wait for the vendor's status).
  if (!objectCaptureScanEnabled()) return <Redirect href="/(vendor)/vendor" />;
  if (!vendor.data) return <Screen><AppBar title={t('objectCapture.flow.title')} back />
    {vendor.isError ? <Button accessibilityLabel={t('common.retry')} onPress={() => { void vendor.refetch(); }}>{t('common.retry')}</Button> : <Spinner />}</Screen>;
  if (!canScanVendorProduct(Platform.OS, 'supported', vendor.data.status)) return <Redirect href="/(vendor)/vendor" />;
  return <ScanFlow key={`${principal.id}:${vendor.data.id}`} vendorId={vendor.data.id} productId={productId} />;
}

function ScanFlow({ vendorId, productId }: { vendorId: string; productId?: string }) {
  const { t, i18n } = useTranslation();
  const [flow, setFlow] = useState<Flow>({ step: 'loading' });
  const [saved, setSaved] = useState<StoredObjectCapture[]>([]);
  const [receipts, setReceipts] = useState<Record<string, UploadReceipt>>({});
  const [uncertainUploads, setUncertainUploads] = useState<Record<string, number>>({});
  const [finishing, setFinishing] = useState(false);
  const [checking, setChecking] = useState(false);
  // OC-06 06b: asked before the first scan; frames are selected and sent only with it.
  const consent = useObjectCaptureConsent();
  const [consentBusy, setConsentBusy] = useState(false);
  const navigation = useNavigation();
  const [confirm, setConfirm] = useState<{ action: () => void } | null>(null);
  const [leaving, setLeaving] = useState<{ action: () => void } | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  // OC-09 M1b: the stored pre-check is being read for this product (at most two seconds); its Select shows the wait.
  const [prechecking, setPrechecking] = useState<string | null>(null);
  // OC-06 06f: the pre-check step's photos and answer; `precheckRun` drops a late answer once the step is left.
  const [precheck, setPrecheck] = useState<PrecheckRun>(NO_PRECHECK);
  const precheckRun = useRef(0);
  const consentState = useRef(consent.state);
  useEffect(() => { consentState.current = consent.state; }, [consent.state]);
  // OC-06 06c-3: the leave-check answer kept on the phone for this product's last scan, shown again before the next one.
  const [keptAdvice, setKeptAdvice] = useState<{ productId: string; advice: CaptureAdvice[] } | null>(null);
  const adviceEntries = useAdviceEntries();
  const entry = useRef(0);
  const titleRef = useRef<Text>(null);
  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    const handle = findNodeHandle(titleRef.current);
    if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
  }, [flow.step]);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const cancelPending = useRef(false);
  const scope = useRef({ active: false, generation: 0, busy: false });
  const reconstructing = useRef<string | null>(null);
  const upload = useRef<ReturnType<typeof uploadObjectCapture> | null>(null);
  const products = useScanProducts(vendorId, flow.step === 'picker');
  const fraction = useObjectReconstructionProgress(flow.step === 'reconstructing' ? flow.captureId ?? null : null);
  const alive = (generation: number) => scope.current.active && scope.current.generation === generation;

  const loadSaved = useCallback(() => {
    if (!scope.current.active || scope.current.busy) return;
    const generation = scope.current.generation;
    scope.current.busy = true;
    setFlow({ step: 'loading' }); setError(null);
    // A running outbox flush deletes and trims captures, so it gets two seconds to finish. The scan never waits longer
    // for the evidence upload: after that the list is read beside the flush, and what the flush may still delete is
    // left out below.
    let idle = true;
    void evidenceIdle().then((settled) => { idle = settled; return listObjectCaptures(); }).then(async (captures) => {
      let remaining: StoredObjectCapture[] = [];
      const uploaded: Record<string, UploadReceipt> = {};
      const attempts: Record<string, number> = {};
      let waiting = false;
      for (const capture of captures) {
        if (!scope.current.active || scope.current.generation !== generation) return;
        const receipt = await readUploadReceipt(capture.captureId);
        // The model is sent and its reference frames still wait (06c-2): not offered here; the outbox below sends them.
        if (receipt?.evidence && (capture.evidenceCount ?? 0) > 0) { waiting = true; continue; }
        // The flush is sending this capture's frames right now and deletes it when it is done.
        if (!idle && evidenceInFlight() === capture.captureId) continue;
        if (receipt) {
          try { await discardSavedCapture(capture.captureId, receipt); continue; }
          catch { uploaded[capture.captureId] = receipt; }
        }
        // Only frames are left and nothing says which model they belong to: they can never be sent.
        if (!receipt && !capture.hasModel && capture.imageCount === 0 && (capture.evidenceCount ?? 0) > 0) {
          try { await discardObjectCapture(capture.captureId); continue; } catch { /* listed, with Discard */ }
        }
        const startedAt = await readUncertainUpload(capture.captureId);
        if (startedAt !== null) attempts[capture.captureId] = startedAt;
        remaining.push(capture);
      }
      if (!scope.current.active || scope.current.generation !== generation) return;
      if (!idle && remaining.length) {
        // Read beside a flush: a capture it finished meanwhile is gone. Offer only what is still on the phone.
        const present = new Set((await listObjectCaptures().catch(() => captures)).map((capture) => capture.captureId));
        remaining = remaining.filter((capture) => present.has(capture.captureId));
        if (!scope.current.active || scope.current.generation !== generation) return;
      }
      setSaved(remaining); setReceipts(uploaded); setUncertainUploads(attempts);
      setFlow({ step: remaining.length ? 'resume' : 'picker' });
      // The app's root flushes on sign-in and on foreground; this covers a vendor who simply comes back to this screen.
      if (waiting) void flushEvidence();
    }).catch((failure: unknown) => {
      if (scope.current.active && scope.current.generation === generation) {
        setError(objectCaptureErrorMessage(failure)); setFlow({ step: 'loadError' });
      }
    }).finally(() => { if (scope.current.generation === generation) scope.current.busy = false; });
  }, []);
  useFocusEffect(useCallback(() => {
    scope.current = { active: true, generation: scope.current.generation + 1, busy: false };
    loadSaved();
    return () => {
      scope.current.active = false; scope.current.generation += 1;
      entry.current += 1; setPrechecking(null);
      upload.current?.cancel();
      if (reconstructing.current) void cancelReconstruction(reconstructing.current).catch(() => {});
    };
  }, [loadSaved]));

  const working = flow.step === 'reconstructing' || flow.step === 'uploading';
  usePreventRemove(working && !leaving, ({ data }) => {
    setConfirm({ action: () => navigation.dispatch(data.action) });
  });
  useEffect(() => { leaving?.action(); }, [leaving]);
  const dropPrecheck = () => { entry.current += 1; setPrechecking(null); scope.current.busy = false; };
  const back = () => {
    if (prechecking) { dropPrecheck(); router.back(); return; }
    if (scope.current.busy && !working) return;
    if (flow.step === 'tips' || flow.step === 'scanWarning' || flow.step === 'precheck') {
      precheckRun.current += 1; setPrecheck(NO_PRECHECK); setError(null); setFlow({ step: 'picker' });
    }
    else if (flow.step === 'review' || flow.step === 'uncertain') loadSaved();
    else if (working) setConfirm({ action: () => router.back() });
    else router.back();
  };

  // Frames are deleted only on a positive answer: another user is signed in, or the account is loaded and the grant
  // they were selected under is not this user's current one. While the account is unknown (loading, offline) they stay.
  const mustDropEvidence = (owner: { evidenceUserId?: string; evidenceGrantedAt?: string }) =>
    owner.evidenceUserId !== consent.userId || consent.grant === 'none' ||
    (consent.grant !== 'unknown' && !sameGrant(consent.grant.grantedAt, owner.evidenceGrantedAt));
  // The frames of a model go with it when they are the signed-in user's and nothing says the grant is gone. The outbox
  // checks the grant against the server again before anything is sent.
  const evidenceOf = (model: ObjectReconstructionResult): UploadInput['evidence'] =>
    model.evidence?.length && consent.userId && model.evidenceUserId === consent.userId && model.evidenceGrantedAt && !mustDropEvidence(model)
      ? { userId: consent.userId, consentVersion: Number(model.evidenceConsentVersion) || 0, grantedAt: model.evidenceGrantedAt, frames: model.evidence.length }
      : undefined;
  const buildModel = async (captureId: string, meta: ObjectCaptureMeta, hasModel = false, startedAt?: number,
    owner?: { evidenceUserId?: string; evidenceGrantedAt?: string }) => {
    const generation = scope.current.generation;
    reconstructing.current = captureId;
    cancelPending.current = false; setCancelling(false);
    setError(null);
    setFlow({ step: hasModel ? 'reviewLoading' : 'reconstructing', captureId, meta });
    try {
      const request = consent.request;
      // Frames of another user, or of a grant that is known to be gone, are deleted before anything else (06b).
      if (owner?.evidenceUserId && mustDropEvidence(owner)) await removeObjectCaptureEvidence(captureId).catch(() => {});
      // For a completed capture this only retrieves its cached file URL; no photogrammetry starts.
      const model = request ? await reconstructObjectWithEvidence(captureId, request) : await reconstructObject(captureId);
      if (alive(generation)) {
        setFlow({ step: startedAt === undefined ? 'review' : 'uncertain', captureId, meta, model, startedAt });
        if (startedAt !== undefined) setError(t('objectCapture.flow.uploadErrors.uncertain'));
      }
    } catch (failure) {
      if (alive(generation)) {
        setError(objectCaptureErrorMessage(failure));
        // Keep the resume controls available for retry/discard, including failed/cancelled reconstruction.
        setFlow({ step: 'resume' });
        try { const captures = await listObjectCaptures(); if (alive(generation)) setSaved(captures); }
        catch { /* A retained native session can remain BUSY; the Retry button reloads later. */ }
      }
    } finally {
      if (alive(generation)) { reconstructing.current = null; scope.current.busy = false; cancelPending.current = false; setCancelling(false); }
    }
  };
  const resume = (capture: StoredObjectCapture) => {
    // Held while the consent is still being read (at most three seconds): what happens to the frames depends on it.
    if (scope.current.busy || receipts[capture.captureId] || !canResumeCapture(capture, vendorId) || consent.state === 'loading') return;
    scope.current.busy = true;
    void buildModel(capture.captureId, { productId: capture.meta.productId, productName: capture.meta.productName, vendorId: capture.meta.vendorId },
      capture.hasModel, uncertainUploads[capture.captureId], capture.meta);
  };
  const discard = async (captureId: string, fromReview = false) => {
    if (scope.current.busy) return;
    scope.current.busy = true;
    const generation = scope.current.generation;
    try {
      await discardSavedCapture(captureId, receipts[captureId]);
      if (!alive(generation)) return;
      const remaining = saved.filter((capture) => capture.captureId !== captureId);
      setSaved(remaining); setReceipts((current) => { const next = { ...current }; delete next[captureId]; return next; }); setError(null);
      if (fromReview || !remaining.length) setFlow({ step: remaining.length ? 'resume' : 'picker' });
    } catch (failure) { if (alive(generation)) setError(objectCaptureErrorMessage(failure)); }
    finally { if (alive(generation)) scope.current.busy = false; }
  };
  const start = async () => {
    if (!flow.meta || scope.current.busy) return;
    scope.current.busy = true;
    const generation = scope.current.generation;
    const meta = flow.meta;
    setError(null); setFlow({ step: 'capturing', meta });
    try {
      const capture = await startObjectCapture(meta);
      if (alive(generation)) await buildModel(capture.captureId, meta);
    } catch (failure) {
      if (alive(generation)) {
        setError(objectCaptureErrorMessage(failure));
        const interrupted = !!failure && typeof failure === 'object' && 'code' in failure && (failure.code === 'INTERRUPTED' || failure.code === 'FINISH_FAILED');
        if (interrupted) {
          try {
            const captures = await listObjectCaptures();
            if (alive(generation)) { setSaved(captures); setFlow({ step: 'resume' }); }
          } catch { if (alive(generation)) setFlow({ step: 'resume' }); }
        } else setFlow({ step: 'tips', meta });
      }
    } finally { if (alive(generation)) scope.current.busy = false; }
  };
  // OC-00 rule 28 (a): no preview of the phone's own model here. The first model the vendor sees is the server's, from the
  // status screen once the server is done (the repair child's file when a repair was made, the uploaded one otherwise).
  const sendModel = async () => {
    if (!flow.meta || !flow.model || !flow.captureId || scope.current.busy) return;
    scope.current.busy = true;
    const generation = scope.current.generation;
    const current = flow;
    const meta = flow.meta;
    setError(null); setUploadProgress(0); setFinishing(false); setFlow({ ...flow, step: 'uploading' });
    let acceptedId: string | null = null;
    const evidence = evidenceOf(flow.model);
    // OC-11 rule 34(a): the frame poses go only with frames that will be sent; they are keyed by the frame's slot.
    const operation = uploadObjectCapture({ captureId: flow.captureId, productId: meta.productId, vendorId, uri: flow.model.uri, bytes: flow.model.bytes,
      evidence, captureFacts: captureFactsOf(flow.model, { poses: posesBuildEnabled() && !!evidence }) }, {
      onProgress: (value) => { if (alive(generation)) { setUploadProgress(value); setFinishing((current) => value === 0 ? false : value === 1 || current); } },
      onAccepted: (asset) => {
        acceptedId = asset.id;
        if (alive(generation)) setFlow({ ...current, step: 'accepted', assetId: asset.id });
      },
    });
    upload.current = operation;
    try {
      const result = await operation.promise;
      if (!alive(generation)) return;
      void queryClient.invalidateQueries({ queryKey: ['object-capture-products', vendorId] });
      router.replace({ pathname: '/vendor-scan/status', params: { productId: meta.productId, assetId: acceptedId ?? result.asset.id,
        productName: meta.productName, ...(result.cleanupFailed ? { cleanupFailed: '1' } : {}) } });
    } catch (failure) {
      if (alive(generation)) {
        setError(uploadErrorMessage(failure));
        setFlow({ ...current, step: failure instanceof UploadUncertainError ? 'uncertain' : 'review',
          ...(failure instanceof UploadUncertainError ? { startedAt: failure.startedAt } : {}) });
      }
    } finally { if (alive(generation)) { upload.current = null; scope.current.busy = false; } }
  };
  const checkSentModel = async () => {
    if (!flow.meta || !flow.model || !flow.captureId || flow.startedAt === undefined || scope.current.busy) return;
    scope.current.busy = true; setChecking(true);
    const generation = scope.current.generation;
    const current = flow;
    const meta = flow.meta;
    try {
      const result = await recoverSentUpload({ captureId: flow.captureId, productId: meta.productId, vendorId,
        uri: flow.model.uri, bytes: flow.model.bytes, evidence: evidenceOf(flow.model) }, flow.startedAt, (asset) => {
        if (alive(generation)) setFlow({ ...current, step: 'accepted', assetId: asset.id });
      });
      if (!alive(generation)) return;
      if (result) router.replace({ pathname: '/vendor-scan/status', params: { productId: meta.productId, assetId: result.asset.id,
        productName: meta.productName, ...(result.cleanupFailed ? { cleanupFailed: '1' } : {}) } });
      else { setError(t('objectCapture.flow.notFoundUpload')); setFlow({ ...current, step: 'review' }); }
    } catch { if (alive(generation)) setError(t('objectCapture.flow.uploadErrors.uncertain')); }
    finally { if (alive(generation)) { scope.current.busy = false; setChecking(false); } }
  };
  const viewReceipt = (capture: StoredObjectCapture) => {
    const receipt = receipts[capture.captureId];
    if (!receipt || !canResumeCapture(capture, vendorId) || scope.current.busy) return;
    router.push({ pathname: '/vendor-scan/status', params: { productId: receipt.productId, assetId: receipt.assetId, productName: capture.meta.productName } });
  };
  const cancelModel = async () => {
    if (!flow.captureId || cancelPending.current) return;
    const generation = scope.current.generation;
    cancelPending.current = true; setCancelling(true);
    try { await cancelReconstruction(flow.captureId); }
    catch (failure) {
      if (alive(generation)) { cancelPending.current = false; setCancelling(false); setError(objectCaptureErrorMessage(failure)); }
    }
  };
  // OC-09 M1b: both ways a product becomes the scan's product (the `productId` parameter of the panel's "3D tara" and
  // `scan` message, and a pick from the list) pass here, before the consent step and the tips. When the stored pre-check
  // says a scan will most likely not work, one warning step asks "Scan anyway" or "Cancel"; scanning is never blocked.
  // No pre-check, an error, a timeout or an unknown shape: on to the tips without asking.
  // OC-06 06f: in a build with the phone's camera (`phonePhotosEnabled`) and for a user whose consent is current, the
  // pre-check step comes first; going on from it without a new check keeps the stored warning's way.
  const enterProduct = useCallback((meta: ObjectCaptureMeta) => {
    scope.current.busy = true;
    const generation = scope.current.generation;
    const token = ++entry.current;
    setError(null); setPrechecking(meta.productId);
    void loadScanWarning(meta.productId).then((warning) => {
      if (!scope.current.active || scope.current.generation !== generation || entry.current !== token) return;
      scope.current.busy = false; setPrechecking(null);
      if (phonePhotosEnabled() && consentState.current === 'granted') {
        precheckRun.current += 1; setPrecheck(NO_PRECHECK);
        setFlow({ step: 'precheck', meta, blockers: warning?.blockers ?? [], warned: !!warning });
      } else setFlow(warning ? { step: 'scanWarning', meta, blockers: warning.blockers } : { step: 'tips', meta });
    });
  }, []);
  const takePrecheckPhoto = async () => {
    if (flow.step !== 'precheck' || precheck.state !== 'idle' || precheck.answer || precheck.photos.length >= PRECHECK_MAX_PHOTOS) return;
    const run = precheckRun.current;
    setPrecheck((current) => ({ ...current, state: 'taking' }));
    const photo = await takePhonePhoto();
    if (precheckRun.current !== run) return;
    setPrecheck((current) => ({ ...current, state: 'idle', photos: photo ? [...current.photos, photo].slice(0, PRECHECK_MAX_PHOTOS) : current.photos }));
  };
  const checkPrecheck = async () => {
    if (flow.step !== 'precheck' || !flow.meta || precheck.state !== 'idle' || precheck.answer || !precheck.photos.length) return;
    const run = precheckRun.current;
    setPrecheck((current) => ({ ...current, state: 'checking' }));
    const answer = await runPrecheck(flow.meta.productId, precheck.photos);
    if (precheckRun.current !== run) return;
    setPrecheck((current) => ({ ...current, state: answer ? 'idle' : 'failed', answer }));
  };
  // Never held by the check: going on drops a late answer. A new answer decides the warning; without one the stored one does.
  const leavePrecheck = () => {
    if (flow.step !== 'precheck' || !flow.meta || precheck.state === 'taking') return;
    const meta = flow.meta;
    const answer = precheck.answer;
    precheckRun.current += 1; setPrecheck(NO_PRECHECK); setError(null);
    const warn = answer ? answer.scanWarning : !!flow.warned;
    setFlow(warn ? { step: 'scanWarning', meta, blockers: answer ? answer.blockers : flow.blockers ?? [] } : { step: 'tips', meta });
  };
  const tipsProduct = flow.step === 'tips' ? flow.meta?.productId : undefined;
  useEffect(() => {
    if (!tipsProduct || !consent.userId) return;
    let live = true;
    // A close-up request belongs to the frames of that scan, which are gone by now: it is not repeated before a new shoot.
    void readProductLeaveAdvice(consent.userId, tipsProduct).then((stored) => {
      if (live) setKeptAdvice(stored ? { productId: tipsProduct, advice: stored.advice.filter((advice) => advice.code !== 'TAKE_CLOSEUP') } : null);
    });
    return () => { live = false; };
  }, [tipsProduct, consent.userId]);
  const keptEntries = keptAdvice && keptAdvice.productId === tipsProduct ? adviceEntries(keptAdvice.advice) : [];
  // OC-00 rule 28 (b): the listed size, from the product list this flow read, so that a wrong listing is corrected before the scan.
  const listed = tipsProduct
    ? listedSizeCm(products.data?.pages.flatMap((page) => page.items).find((product) => product.id.toLowerCase() === tipsProduct.toLowerCase()))
    : null;
  const cmText = (value: number) => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(value);
  // The requested product is picked once, the first time the picker is reached (after any resume step), as if tapped.
  // Not found among the vendor's scannable products (all pages) = stay in the picker. Back from tips then shows the picker.
  const requested = useRef(productId ?? null);
  useEffect(() => {
    if (flow.step !== 'picker' || !requested.current || products.isPending) return;
    if (products.isError) { requested.current = null; return; }
    const match = products.data?.pages.flatMap((page) => page.items)
      .find((product) => product.id.toLowerCase() === requested.current && isScannableProduct(product));
    if (match) {
      requested.current = null;
      enterProduct({ productId: match.id, productName: match.name, vendorId });
    } else if (products.hasNextPage) { if (!products.isFetchingNextPage) void products.fetchNextPage(); }
    else requested.current = null;
  }, [flow.step, products, vendorId, enterProduct]);
  const choose = (product: ScanProduct) => {
    if (scope.current.busy) return;
    enterProduct({ productId: product.id, productName: product.name, vendorId });
  };
  const shown = [...new Map(products.data?.pages.flatMap((page) => page.items).map((product) => [product.id, product])).values()]
    .filter(isScannableProduct)
    .filter((product) => product.name.toLocaleLowerCase(i18n.language).includes(search.trim().toLocaleLowerCase(i18n.language)));
  // The consent step stands in for the tips until it is answered; the scan itself never depends on the answer.
  const consentStep = flow.step === 'tips' && (consent.state === 'ask' || consent.state === 'loading');
  const answerConsent = async (grant: boolean) => {
    if (consentBusy) return;
    setConsentBusy(true); setError(null);
    try { await (grant ? consent.give() : consent.decline()); }
    catch { setError(t('objectCapture.consent.grantFailed')); }
    finally { setConsentBusy(false); }
  };
  const title = consentStep ? t('objectCapture.consent.title')
    : flow.step === 'scanWarning' ? t('objectCapture.scanWarning.title')
      // The pre-check is the first part of "before you scan": that title, no new one.
      : t(`objectCapture.flow.titles.${flow.step === 'precheck' ? 'tips' : flow.step}`);
  // 06f: what the pre-check step shows of an answer, all from the shared texts: the route sentence, then the advice.
  const sharedText = (key: string) => i18n.exists(key) && t(key).trim() !== '' ? t(key) : null;
  const precheckRoute = precheck.answer?.route ? sharedText(captureRouteKey(precheck.answer.route)) : null;
  const precheckEntries = precheck.answer
    ? [...(precheckRoute ? [{ sentence: precheckRoute, part: null }] : []), ...adviceEntries(precheck.answer.advice)] : [];
  const precheckHint = flow.step === 'precheck' && !precheck.answer && precheck.state !== 'failed' && precheck.photos.length < PRECHECK_MAX_PHOTOS
    ? sharedText(capturePhotoSlotHintKey(precheck.photos.length === 0 ? 'FRONT' : 'DIAGONAL_LEFT')) : null;
  // The shared, owner-approved blocker sentences; one without a text in this build is left out, never shown as its key.
  const blockerTexts = (flow.step === 'scanWarning' ? flow.blockers ?? [] : [])
    .map(captureScanBlockerKey).filter((key) => i18n.exists(key)).map((key) => t(key)).filter((text) => text.trim() !== '');
  const copy = (value: string) => <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{value}</Text>;
  return <Screen scroll padded={false}>
    <AppBar title={title} titleRef={titleRef} back={flow.step !== 'capturing' && flow.step !== 'accepted'} onBack={back} safeArea={false} />
    <View style={{ padding: spacing.gutter, gap: spacing[4] }} testID="object-capture-flow">
      {!!flow.meta && <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{flow.meta.productName}</Text>}
      <ErrorText testID="object-capture-error" style={{ color: colors.danger }}>{error}</ErrorText>
      {['loading', 'capturing', 'reviewLoading', 'accepted'].includes(flow.step) && <Spinner />}
      {flow.step === 'loadError' && <Button accessibilityLabel={t('common.retry')} onPress={loadSaved}>{t('common.retry')}</Button>}
      {flow.step === 'resume' && <>
        {copy(t('objectCapture.flow.resumeIntro'))}
        {saved.map((capture) => <Card key={capture.captureId} style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{canResumeCapture(capture, vendorId) ? capture.meta.productName : t('objectCapture.flow.otherAccount')}</Text>
          {receipts[capture.captureId] ? copy(t('objectCapture.flow.alreadyUploaded')) : copy(capture.hasModel ? t('objectCapture.flow.modelReady') : t('objectCapture.flow.photos', { count: capture.imageCount }))}
          {!receipts[capture.captureId] && copy(t('objectCapture.flow.deletesIn', { count: daysLeft(capture.createdAt) }))}
          {canResumeCapture(capture, vendorId) && !receipts[capture.captureId] && <Button accessibilityLabel={t('objectCapture.flow.continueCapture', { name: capture.meta.productName })} loading={consent.state === 'loading'} onPress={() => resume(capture)}>{t('objectCapture.flow.continue')}</Button>}
          {canResumeCapture(capture, vendorId) && receipts[capture.captureId] && <Button accessibilityLabel={t('objectCapture.flow.viewStatus')} onPress={() => viewReceipt(capture)}>{t('objectCapture.flow.viewStatus')}</Button>}
          <Button variant="danger" accessibilityLabel={t('objectCapture.flow.discardCapture', { name: canResumeCapture(capture, vendorId) ? capture.meta.productName : t('objectCapture.flow.otherAccount') })} onPress={() => { void discard(capture.captureId); }}>{t('objectCapture.flow.discard')}</Button>
        </Card>)}
        <Button accessibilityLabel={t('objectCapture.flow.reloadSaved')} variant="secondary" onPress={loadSaved}>{t('common.retry')}</Button>
        <Button accessibilityLabel={t('objectCapture.flow.pickAnother')} onPress={() => { if (!scope.current.busy) { setError(null); setFlow({ step: 'picker' }); } }}>{t('objectCapture.flow.pickAnother')}</Button>
      </>}
      {flow.step === 'picker' && <>
        <Field maxFontSizeMultiplier={MAX_FONT_SCALE} label={t('objectCapture.flow.search')} value={search} onChangeText={setSearch} />
        {copy(t('objectCapture.flow.loadedSearch'))}
        {products.isPending && <Spinner />}
        {products.isError && <Button accessibilityLabel={t('common.retry')} onPress={() => { void products.refetch(); }}>{t('common.retry')}</Button>}
        {!products.isPending && !shown.length && copy(t('objectCapture.flow.noProducts'))}
        {shown.map((product) => <Card key={product.id} style={{ gap: spacing[3] }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}>
            {product.thumbnailUrl && <Image testID={`product-thumbnail-${product.id}`} source={{ uri: product.thumbnailUrl }} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 64, height: 64, borderRadius: 8 }} contentFit="cover" />}
            <View style={{ flex: 1, gap: spacing[1] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{product.name}</Text>
              {copy(t('objectCapture.flow.currentModel', { state: t(`objectCapture.flow.modelStates.${currentModelState(product.asset)}`) }))}
            </View>
          </View>
          <Button accessibilityLabel={t('objectCapture.flow.selectProduct', { name: product.name })} loading={prechecking === product.id} onPress={() => choose(product)}>{t('objectCapture.flow.select')}</Button>
        </Card>)}
        {products.hasNextPage && <Button accessibilityLabel={t('objectCapture.flow.loadMore')} variant="secondary" loading={products.isFetchingNextPage} onPress={() => { void products.fetchNextPage(); }}>{t('objectCapture.flow.loadMore')}</Button>}
      </>}
      {flow.step === 'precheck' && !!flow.meta && <>
        {!!precheckHint && copy(precheckHint)}
        {precheck.photos.length > 0 && <View style={{ flexDirection: 'row', gap: spacing[3] }}>
          {precheck.photos.map((photo, index) => <Image key={photo.uri} testID={`object-capture-precheck-photo-${index}`} source={{ uri: photo.uri }} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 96, height: 96, borderRadius: 8 }} contentFit="cover" />)}
        </View>}
        {!precheck.answer && precheck.state !== 'failed' && precheck.photos.length < PRECHECK_MAX_PHOTOS && <Button testID="object-capture-precheck-take" variant="secondary" accessibilityLabel={t('objectCapture.native.manualShot')} loading={precheck.state === 'taking'} disabled={precheck.state === 'checking'} onPress={() => { void takePrecheckPhoto(); }}>{t('objectCapture.native.manualShot')}</Button>}
        {!precheck.answer && precheck.state !== 'failed' && precheck.photos.length > 0 && <Button testID="object-capture-precheck-check" accessibilityLabel={t('objectCapture.precheck.check')} loading={precheck.state === 'checking'} disabled={precheck.state === 'taking'} onPress={() => { void checkPrecheck(); }}>{t('objectCapture.precheck.check')}</Button>}
        {precheck.state === 'failed' && <Text testID="object-capture-precheck-unavailable" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.precheck.unavailable')}</Text>}
        {precheckEntries.length > 0 && <ScanAdviceCard testID="object-capture-precheck" advice={{ entries: precheckEntries, band: null, none: false }} stopped={false} decides={false} />}
        <Button testID="object-capture-precheck-continue" variant={precheck.answer || precheck.state === 'failed' ? 'primary' : 'secondary'} accessibilityLabel={t('objectCapture.flow.continue')} disabled={precheck.state === 'taking'} onPress={leavePrecheck}>{t('objectCapture.flow.continue')}</Button>
      </>}
      {flow.step === 'scanWarning' && !!flow.meta && <>
        {blockerTexts.length > 0 && <Card testID="object-capture-scan-warning" style={{ gap: spacing[3] }}>
          {blockerTexts.map((text) => <Text key={text} maxFontSizeMultiplier={MAX_FONT_SCALE}>{text}</Text>)}
        </Card>}
        <Button accessibilityLabel={t('objectCapture.scanWarning.scanAnyway')} onPress={() => { const meta = flow.meta; setError(null); setFlow({ step: 'tips', meta }); }}>{t('objectCapture.scanWarning.scanAnyway')}</Button>
        <Button accessibilityLabel={t('common.cancel')} variant="secondary" onPress={() => { setError(null); setFlow({ step: 'picker' }); }}>{t('common.cancel')}</Button>
      </>}
      {consentStep && (consent.state === 'ask' && consent.text
        ? <ConsentCard testID="object-capture-consent" text={consent.text} busy={consentBusy} error={null}
            labels={{ checkbox: t('objectCapture.consent.checkbox'), grant: t('objectCapture.consent.grant'),
              decline: t('objectCapture.consent.decline'), draft: t('objectCapture.consent.draft') }}
            onGrant={() => { void answerConsent(true); }} onDecline={() => { void answerConsent(false); }} />
        : <Spinner />)}
      {flow.step === 'tips' && !consentStep && <>
        {listed && <Card testID="object-capture-listed-size" style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.flow.listedSize', { width: cmText(listed.width), depth: cmText(listed.depth), height: cmText(listed.height) })}</Text>
          {copy(t('objectCapture.flow.listedSizeCheck'))}
        </Card>}
        <Card style={{ gap: spacing[3] }}><Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.flow.tips.title')}</Text>{['lighting', 'surface', 'walk', 'server'].map((key) => <Text key={key} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(`objectCapture.flow.tips.${key}`)}</Text>)}</Card>
        {keptEntries.length > 0 && <ScanAdviceCard testID="object-capture-kept-advice" advice={{ entries: keptEntries, band: null, none: false }} stopped={false} decides={false} />}
        <Button accessibilityLabel={t('objectCapture.flow.start')} onPress={() => { void start(); }}>{t('objectCapture.flow.start')}</Button>
      </>}
      {flow.step === 'reconstructing' && <>
        <ScanProgress fraction={fraction} label={t('objectCapture.flow.titles.reconstructing')} />
        {copy(t('objectCapture.flow.keepOpen'))}
        <Button accessibilityLabel={t('common.cancel')} loading={cancelling} variant="secondary" onPress={() => { void cancelModel(); }}>{t('common.cancel')}</Button>
      </>}
      {flow.step === 'review' && flow.model && <>
        {copy(t('objectCapture.flow.fileSize', { mb: new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(flow.model.bytes / 1_048_576) }))}
        <Button accessibilityLabel={t('objectCapture.flow.upload')} onPress={() => { void sendModel(); }}>{t('objectCapture.flow.upload')}</Button>
        <Button accessibilityLabel={t('objectCapture.flow.discard')} variant="danger" onPress={() => { if (flow.captureId) void discard(flow.captureId, true); }}>{t('objectCapture.flow.discard')}</Button>
      </>}
      {flow.step === 'uncertain' && <>
        <Button accessibilityLabel={t('objectCapture.flow.checkAgain')} loading={checking} onPress={() => { void checkSentModel(); }}>{t('objectCapture.flow.checkAgain')}</Button>
        <Button accessibilityLabel={t('objectCapture.flow.uploadAgain')} variant="secondary" disabled={checking} onPress={() => { void sendModel(); }}>{t('objectCapture.flow.uploadAgain')}</Button>
      </>}
      {flow.step === 'uploading' && <>
        <ScanProgress fraction={uploadProgress} label={t('objectCapture.flow.titles.uploading')} />
        {finishing ? copy(t('objectCapture.flow.finishing')) : <Button accessibilityLabel={t('common.cancel')} variant="secondary" onPress={() => upload.current?.cancel()}>{t('common.cancel')}</Button>}
      </>}
    </View>
    <Modal visible={!!confirm} transparent animationType="fade" onRequestClose={() => setConfirm(null)}>
      <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', backgroundColor: '#0008', padding: spacing.gutter }}><Card style={{ gap: spacing[4] }}>
        {copy(t('objectCapture.flow.leaveNotice'))}
        <Button accessibilityLabel={t('objectCapture.flow.keepWorking')} variant="secondary" onPress={() => setConfirm(null)}>{t('objectCapture.flow.keepWorking')}</Button>
        <Button accessibilityLabel={t('objectCapture.flow.leave')} onPress={() => { const next = confirm; setConfirm(null); setLeaving(next); }}>{t('objectCapture.flow.leave')}</Button>
      </Card></View>
    </Modal>
  </Screen>;
}
