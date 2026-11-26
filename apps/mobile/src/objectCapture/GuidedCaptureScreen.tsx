import { Redirect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { ConsentCard } from '../legal/ConsentCard';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Checkbox, Chip, Field, Screen, Spinner } from '../ui';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { useObjectCaptureConsent } from './consent';
import {
  deleteProductDepthCapture, isProductDepthCaptureSupported, listProductDepthCaptures, productCaptureAppendSource, productCaptureFileSource,
  productDepthCaptureEnabled,
  readProductCaptureDraft, readProductDepthManifest, PRODUCT_CAPTURE_TEMPLATES, type ProductCaptureEntry, type ProductCaptureSize,
  type ProductCaptureTemplateId,
} from './depthCapture';
import {
  appendGuidedDiagnostics, captureGuidedStill, guidedCaptureAvailable, guidedCaptureErrorMessage, resumeGuidedCapture, setGuidedLine, setGuidedNotShot,
  startGuidedCapture, subscribeGuidedCapture, type GuidedCaptureForm, type GuidedCaptureResult,
} from './guidedCapture';
import { GuidedController } from './guidedController';
import { NO_PROGRESS, progressFromDraft, type PlanProgress } from './guidedPlan';
import { materialParts, shotPlan } from './shotPlan';
import { SkeletonResultCard } from './SkeletonResultCard';
import { GlbPreview } from './GlbPreview';
import { requestSkeleton, SkeletonRequestError, submitCapture } from './skeletonRequest';
import { runningSkeleton, singleRequest, type SkeletonResult } from './skeletonResult';

/**
 * OC-12 S4R-5: the test-stack guided capture's own route (`/vendor-scan/guided`, not inside the Apple Object Capture
 * flow). Only with `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1` on a LiDAR iPhone whose client has the bridge, and after the
 * OBJECT_CAPTURE consent. The form (§12.1.1), then the native ARKit host; this screen stays mounted beneath it and drives
 * it through GuidedController. Its sentences are held (`PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED`): the flag is the hold.
 *
 * OC-12 S7a: after a capture ends `finished`, its view frames' depth goes to the skeleton route and the result card shows
 * the progress line (`measured` current while the request runs), then the server's answer; a failed request shows the card
 * failed at `measured` and one error line. Without the native file source (S7b) no request is made and no card is shown.
 * The card's preview opens the fitted model (`GlbPreview`, from `?model=glb`); its one photo request appends one more
 * still to the measured capture (`prepareProductDepthAppend`, then a resume) and measures again. No submit yet (the CLO's
 * NO-GO on storage: docs/tasks/capture/OC-12-clo-opinion.md).
 *
 * OC-12 §19 (device test 1): the form's fourth choice, "another product" (an armchair, a sofa, a table...), has no template:
 * it says so at the start, points to the photo scan and never starts the camera. No error takes the vendor off this screen. A failed start or resume shows its own sentence
 * with the native code and "Tekrar dene", which launches the same capture again (the same form, or the same draft).
 */

/** The form's choice: a template, or another product that has none yet (screen-local, never a template id). */
export type GuidedFormChoice = ProductCaptureTemplateId | 'other';

export type GuidedFormInput = {
  templateId: GuidedFormChoice;
  width: string; depth: string; height: string;
  againstWall: boolean; bottomVisible: boolean;
  hints: Record<string, string>;
};

const cm = (text: string): number | null => {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value >= 1 && value <= 1000 ? value : null;
};

/** The bridge's form from the inputs: all three sizes (cm → m) or none; hints trimmed, empty ones dropped; a product
 * against a wall declares its back unseen. Null when the sizes are partly filled or out of range, or for another product
 * (no template). */
export function guidedFormOf(input: GuidedFormInput): GuidedCaptureForm | null {
  if (input.templateId === 'other') return null;
  const texts = [input.width, input.depth, input.height];
  let declared: ProductCaptureSize | null = null;
  if (texts.some((text) => text.trim() !== '')) {
    const [w, d, h] = texts.map(cm);
    if (w == null || d == null || h == null) return null;
    declared = { width: w / 100, depth: d / 100, height: h / 100 };
  }
  const parts = materialParts(input.templateId);
  const materialHints = Object.fromEntries(Object.entries(input.hints)
    .map(([part, hint]) => [part, hint.trim().slice(0, 200)] as const)
    .filter(([part, hint]) => parts.includes(part) && hint !== ''));
  return { templateId: input.templateId, declared, againstWall: input.againstWall, bottomVisible: input.bottomVisible, materialHints,
    declaredUnseen: input.againstWall ? ['back'] : [] };
}

type Running = { templateId: ProductCaptureTemplateId; progress: PlanProgress; hints: Record<string, string>; declared: ProductCaptureSize | null };

export function GuidedCaptureScreen() {
  const { t } = useTranslation();
  const consent = useObjectCaptureConsent();
  const ownerKey = consent.userId;
  const [input, setInput] = useState<GuidedFormInput>({ templateId: 'cantilever_chair', width: '', depth: '', height: '',
    againstWall: false, bottomVisible: true, hints: {} });
  const [drafts, setDrafts] = useState<ProductCaptureEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [skeleton, setSkeleton] = useState<SkeletonResult | null>(null);
  const [skeletonError, setSkeletonError] = useState<string | null>(null);
  // Review finding 2: the measurement of the latest capture only. A new capture or a newer measurement makes an older
  // reply stale, and a stale reply is dropped (it never shows under another capture).
  const measurement = useRef(0);
  // The measured capture, its preview model and whether the preview is open (the card's actions).
  const [measured, setMeasured] = useState<string | null>(null);
  const [model, setModel] = useState<Uint8Array | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const appending = useRef(false);
  // The last launch, for "Tekrar dene" after a failure (§19).
  const lastRun = useRef<{ running: Running; launch: () => Promise<GuidedCaptureResult> } | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [submitLine, setSubmitLine] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const enabled = productDepthCaptureEnabled() && isProductDepthCaptureSupported() && guidedCaptureAvailable();

  const refresh = useCallback(async () => {
    if (!ownerKey) return;
    const rows = await listProductDepthCaptures(ownerKey).catch(() => []);
    if (mounted.current) setDrafts(rows.filter((row) => row.status === 'draft'));
  }, [ownerKey]);
  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);

  if (!enabled) return <Redirect href="/" />;

  const measure = async (captureId: string) => {
    const source = productCaptureFileSource();
    if (!ownerKey || !source) return;
    const id = ++measurement.current;
    const current = () => mounted.current && measurement.current === id;
    setSkeleton(runningSkeleton()); setSkeletonError(null); setMeasured(captureId); setModel(null); setPreviewOpen(false); setSubmitLine(null);
    try {
      const manifest = await readProductDepthManifest(ownerKey, captureId);
      if (!manifest) throw new Error('MANIFEST_INVALID');
      const answer = await requestSkeleton(manifest, await source(ownerKey, captureId));
      if (current()) { setSkeleton(answer.result); setModel(answer.model); }
    } catch {
      if (current()) { setSkeleton(runningSkeleton('failed')); setSkeletonError(t('objectCapture.skeleton.requestFailed')); }
    }
  };

  const run = async (running: Running, launch: () => Promise<GuidedCaptureResult>) => {
    if (busy) return;
    lastRun.current = { running, launch };
    setBusy(true); setError(null); setCanRetry(false); setResult(null); setSkeleton(null); setSkeletonError(null); setMeasured(null); setModel(null); setPreviewOpen(false);
    measurement.current += 1;
    const controller = new GuidedController(shotPlan(running.templateId), running.progress, {
      t: (key, options) => t(key, options), hints: running.hints, declared: running.declared, now: () => Date.now(),
      setLine: (line, progress, notShotEnabled) => { void setGuidedLine(line, progress, notShotEnabled).catch(() => undefined); },
      setNotShot: (targets) => setGuidedNotShot(targets), capture: (request) => captureGuidedStill(request), onProgress: () => undefined,
      log: (fields) => appendGuidedDiagnostics(fields),
    });
    const unsubscribe = subscribeGuidedCapture((body) => controller.onSignals(body), (action) => controller.onAction(action));
    try {
      const outcome = await launch();
      if (!mounted.current) return;
      // §19: a capture kept as paused because its manifest or draft could not be written says so, with the code.
      const storage = outcome.status === 'paused' && outcome.endReason === 'storage';
      setResult(outcome.status === 'cancelled' ? t('objectCapture.guided.result.cancelled')
        : t(`objectCapture.guided.result.${storage ? 'pausedStorage' : outcome.status}`, { count: outcome.frameCount }));
      if (outcome.status === 'finished') void measure(outcome.captureId);
    } catch (failure) {
      if (mounted.current) { setError(guidedCaptureErrorMessage(failure)); setCanRetry(true); }
    } finally {
      unsubscribe();
      if (mounted.current) { setBusy(false); void refresh(); }
    }
  };

  const form = guidedFormOf(input);
  const other = input.templateId === 'other';
  const start = () => {
    if (!ownerKey || !form || other) return;
    void run({ templateId: form.templateId, progress: NO_PROGRESS, hints: form.materialHints, declared: form.declared }, () => startGuidedCapture(ownerKey, form));
  };
  // The card's one request for a photo: the measured (finished) capture takes one more still in its own world frame,
  // then is measured again (the run's `finished` outcome). Earlier frames stay as they are.
  const appendSource = productCaptureAppendSource();
  const requestPhoto = async () => {
    // One append at a time: a second tap while one is being prepared does nothing (it would clear the first's outcome).
    if (!ownerKey || !measured || !appendSource || appending.current || busy) return;
    appending.current = true;
    const captureId = measured;
    try {
      await appendSource(ownerKey, captureId);
      const draft = await readProductCaptureDraft(ownerKey, captureId);
      if (!draft) throw new Error('NOT_FOUND');
      const plan = shotPlan(draft.templateId);
      void run({ templateId: draft.templateId, progress: progressFromDraft(plan, draft.frames, draft.notShot), hints: draft.materialHints,
        declared: draft.declared }, () => resumeGuidedCapture(ownerKey, captureId));
    } catch {
      if (mounted.current) setSkeletonError(t('objectCapture.skeleton.appendFailed'));
    } finally {
      appending.current = false;
    }
  };

  // "Onaya gönder", test stack only (owner 2026-11-26): the server stores it for the listed test accounts and refuses
  // everyone else (NOT_FOUND / SUBMIT_NOT_OPEN), which reads here as one line.
  const submitMeasured = async () => {
    const source = productCaptureFileSource();
    if (!ownerKey || !measured || !source || submitting) return;
    setSubmitting(true); setSubmitLine(null);
    try {
      const manifest = await readProductDepthManifest(ownerKey, measured);
      if (!manifest) throw new SkeletonRequestError('MANIFEST_INVALID', 0);
      const stored = await submitCapture(manifest, await source(ownerKey, measured));
      if (mounted.current) setSubmitLine(t('objectCapture.skeleton.submitted', { date: stored.expiresAt.slice(0, 10) }));
    } catch (error) {
      const code = error instanceof SkeletonRequestError ? error.code : '';
      if (mounted.current) setSubmitLine(t(code === 'SUBMIT_NOT_OPEN' || code === 'NOT_FOUND' ? 'objectCapture.skeleton.submitNotOpen' : 'objectCapture.skeleton.submitFailed'));
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };

  const resume = async (entry: ProductCaptureEntry) => {
    if (!ownerKey) return;
    const draft = await readProductCaptureDraft(ownerKey, entry.captureId).catch(() => null);
    if (!draft) { setError(t('objectCapture.errors.notFound')); return; }
    const plan = shotPlan(draft.templateId);
    void run({ templateId: draft.templateId, progress: progressFromDraft(plan, draft.frames, draft.notShot), hints: draft.materialHints,
      declared: draft.declared }, () => resumeGuidedCapture(ownerKey, entry.captureId));
  };
  const retry = () => {
    const last = lastRun.current;
    if (last) void run(last.running, last.launch);
  };
  const remove = async (entry: ProductCaptureEntry) => {
    if (!ownerKey) return;
    await deleteProductDepthCapture(ownerKey, entry.captureId).catch(() => undefined);
    void refresh();
  };
  const answerConsent = async (grant: boolean) => {
    setConsentBusy(true);
    try { await (grant ? consent.give() : consent.decline()); } finally { if (mounted.current) setConsentBusy(false); }
  };
  const label = (key: string) => <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t(key)}</Text>;

  return <Screen scroll>
    <AppBar title={t('objectCapture.guided.title')} back safeArea={false} />
    <View testID="guided-capture" style={{ gap: spacing[4] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.guided.entryHint')}</Text>
      {consent.state === 'loading' && <Spinner />}
      {consent.state === 'ask' && consent.text && <ConsentCard testID="guided-capture-consent" text={consent.text} busy={consentBusy} error={null}
        labels={{ checkbox: t('objectCapture.consent.checkbox'), grant: t('objectCapture.consent.grant'),
          decline: t('objectCapture.consent.decline'), draft: t('objectCapture.consent.draft') }}
        onGrant={() => { void answerConsent(true); }} onDecline={() => { void answerConsent(false); }} />}
      {consent.state === 'granted' && <>
        <Card style={{ gap: spacing[3] }}>
          {label('objectCapture.guided.template')}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            {PRODUCT_CAPTURE_TEMPLATES.map((id) => <Chip key={id} testID={`guided-template-${id}`} active={input.templateId === id}
              onPress={() => setInput({ ...input, templateId: id, hints: {} })}>{t(`objectCapture.guided.templates.${id}`)}</Chip>)}
            <Chip testID="guided-template-other" active={other} onPress={() => setInput({ ...input, templateId: 'other', hints: {} })}>
              {t('objectCapture.guided.otherProduct')}</Chip>
          </View>
          {other && <Text testID="guided-other-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
            {t('objectCapture.guided.otherProductNote')}</Text>}
          {!other && <>
          {label('objectCapture.guided.size')}
          {(['width', 'depth', 'height'] as const).map((key) => <Field key={key} testID={`guided-size-${key}`} label={t(`objectCapture.guided.${key}`)}
            keyboardType="decimal-pad" value={input[key]} onChangeText={(text) => setInput({ ...input, [key]: text })} />)}
          {!form && <ErrorText testID="guided-size-error" style={{ color: colors.danger }}>{t('objectCapture.guided.sizeInvalid')}</ErrorText>}
          <Checkbox testID="guided-against-wall" label={t('objectCapture.guided.againstWall')} checked={input.againstWall}
            onChange={(againstWall) => setInput({ ...input, againstWall })} />
          <Checkbox testID="guided-bottom-visible" label={t('objectCapture.guided.bottomVisible')} checked={input.bottomVisible}
            onChange={(bottomVisible) => setInput({ ...input, bottomVisible })} />
          {label('objectCapture.guided.hints')}
          {(input.templateId === 'other' ? [] : materialParts(input.templateId)).map((part) => <Field key={part} testID={`guided-hint-${part}`} label={t(`objectCapture.guided.parts.${part}`)}
            value={input.hints[part] ?? ''} maxLength={200} onChangeText={(text) => setInput({ ...input, hints: { ...input.hints, [part]: text } })} />)}
          </>}
          <Button testID="guided-start" accessibilityLabel={t('objectCapture.guided.start')} loading={busy} disabled={!form || other || busy}
            onPress={start}>{t('objectCapture.guided.start')}</Button>
        </Card>
        {drafts.length > 0 && <Card testID="guided-drafts" style={{ gap: spacing[3] }}>
          {label('objectCapture.guided.drafts')}
          {drafts.map((entry) => <View key={entry.captureId} style={{ gap: spacing[2] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.guided.draftRow', { template: t(`objectCapture.guided.templates.${entry.templateId}`), frames: entry.frameCount })}</Text>
            <View style={{ flexDirection: 'row', gap: spacing[2] }}>
              <Button testID={`guided-resume-${entry.captureId}`} size="sm" disabled={busy} onPress={() => { void resume(entry); }}>{t('objectCapture.guided.resume')}</Button>
              <Button testID={`guided-delete-${entry.captureId}`} size="sm" variant="secondary" disabled={busy} onPress={() => { void remove(entry); }}>{t('objectCapture.guided.delete')}</Button>
            </View>
          </View>)}
        </Card>}
      </>}
      {result && <Text testID="guided-result" maxFontSizeMultiplier={MAX_FONT_SCALE}>{result}</Text>}
      {skeleton && <SkeletonResultCard result={skeleton}
        onPreview={model ? () => setPreviewOpen(true) : undefined}
        onSubmit={skeleton.stage === 'done' && skeleton.templateMatch && measured && !submitting ? () => { void submitMeasured(); } : undefined}
        onRequest={appendSource && measured && singleRequest(skeleton)?.kind === 'photo' ? () => { void requestPhoto(); } : undefined} />}
      {previewOpen && model && <Card testID="skeleton-preview-view" style={{ gap: spacing[3], alignItems: 'center' }}>
        <GlbPreview glb={model} />
        <Button testID="skeleton-preview-close" size="sm" variant="secondary" onPress={() => setPreviewOpen(false)}>{t('objectCapture.skeleton.previewView.close')}</Button>
      </Card>}
      {skeletonError && <ErrorText testID="skeleton-error" style={{ color: colors.danger }}>{skeletonError}</ErrorText>}
      {submitLine && <Text testID="skeleton-submit-line" maxFontSizeMultiplier={MAX_FONT_SCALE}>{submitLine}</Text>}
      <ErrorText testID="guided-error" style={{ color: colors.danger }}>{error}</ErrorText>
      {error && canRetry && <Button testID="guided-retry" variant="secondary" disabled={busy} onPress={retry}>{t('objectCapture.guided.retry')}</Button>}
    </View>
  </Screen>;
}
