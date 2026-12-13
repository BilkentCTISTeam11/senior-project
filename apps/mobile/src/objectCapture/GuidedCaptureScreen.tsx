import { Redirect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import i18n from '../i18n';
import { ConsentCard } from '../legal/ConsentCard';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Field, Screen, Spinner } from '../ui';
import { ErrorText } from '../ui/ErrorText';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { useVendorMe } from '../vendor/vendor.api';
import { useObjectCaptureConsent } from './consent';
import {
  deleteProductDepthCapture, isProductDepthCaptureSupported, listProductDepthCaptures, manifestWithLabels, productCaptureAppendSource,
  guidedCaptureBuild, guidedEntryShown, productCaptureFileSource, type GuidedCaptureBuild,
  PRODUCT_CAPTURE_MAX_FRAMES, readProductCaptureDraft, readProductDepthManifest, type ProductCaptureDraft, type ProductCaptureEntry, type ProductCaptureFrameLabel,
  type ProductCaptureManifest, type ProductCaptureSize, type ProductCaptureTemplateId,
} from './depthCapture';
import { requestGuide, requestRecognise } from './captureAi';
import {
  appendGuidedDiagnostics, captureGuidedStill, endGuidedCapture, guidedCaptureAvailable, guidedCaptureErrorMessage, prepareGuidedAiImage, resumeGuidedCapture,
  setGuidedFrameLabel, setGuidedLine, setGuidedNotShot, setGuidedDropped, setGuidedNoTemplate, setGuidedTemplate, setGuidedTurned, setGuidedTurnMode, setGuidedUnseen, startGuidedCapture, subscribeGuidedCapture,
  type GuidedCaptureForm,
  type GuidedCaptureResult,
} from './guidedCapture';
import { GUIDE_WAIT_MS, GuidedController, guidedErrorCode, type GuidedStart } from './guidedController';
import { SkeletonResultCard } from './SkeletonResultCard';
import { GlbPreview } from './GlbPreview';
import { requestSkeleton, SkeletonRequestError, submitCapture } from './skeletonRequest';
import { failedCard, runningSkeleton, singleRequest, type SkeletonResult } from './skeletonResult';
import { failureFacts } from './xhrPost';
import { captureAiRouteOutcome, CaptureRecorder, noteCaptureAiRoute, recordedAnswer, recordingStartOption } from './recording';
import { captureAiErrorCode } from './captureAi';
import type { GuidedStartOptions } from './guidedCapture';
import type { GuidedControllerDeps } from './guidedController';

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
 * OC-12 §19 (device test 1): no error takes the vendor off this screen. A failed start or resume shows its own sentence
 * with the native code and "Tekrar dene", which launches the same capture again (the same form, or the same draft).
 *
 * OC-12 §20 (capture flow v2): the form asks no template and its sizes are optional; the AI names the product during the
 * capture (GuidedController). The "another product" note of §19 is now the fallback when no template fits and the vendor
 * picks the photo route in the host.
 */

/**
 * OC-12 §20.1 (capture flow v2): the form asks no template. The capture starts with this one as a placeholder in its
 * header (the manifest needs a known template), marked unconfirmed; the AI's line ("Onayla") or a chip ("Değiştir")
 * sets the real one during the capture (`setProductCaptureTemplate`). A capture finished before that is not measured.
 */
export const PROVISIONAL_TEMPLATE_ID: ProductCaptureTemplateId = 'armchair';
/** The form's one material hint (any part): its key in the manifest's `materialHints`. */
export const GENERAL_HINT_KEY = 'product';

/** OC-12 §12 P2.3: the form asks no wall and no bottom (inferred, then confirmed on the sheet after the scan). */
export type GuidedFormInput = {
  width: string; depth: string; height: string;
  /** One free material hint (e.g. "kahve kumaş, ahşap ayak"); optional. */
  hint: string;
};

/**
 * OC-12 §22.3 W1.2: why the card's one photo request could not append a still, from the native code: NOT_FOUND (the
 * finished capture or its saved AR map is not there: neutral, the phone cannot tell which), BUSY (the capture is being
 * written), else the generic line with the code (`UNKNOWN` without one). A full capture (40 stills) has no code of its
 * own (native INVALID_ARGUMENT also means an unreadable manifest): the screen says "full" before asking (`requestPhoto`).
 */
export function appendFailureMessage(error: unknown): string {
  const code = guidedErrorCode(error);
  return i18n.t(`objectCapture.skeleton.appendFailed.${code === 'NOT_FOUND' || code === 'BUSY' ? code : 'other'}`, { code });
}

const cm = (text: string): number | null => {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value >= 1 && value <= 1000 ? value : null;
};

/** The bridge's form from the inputs: all three sizes (cm → m) or none (sizes are optional, only the AR lines' start);
 * the hint trimmed (dropped when empty). §12 P2.3: the capture starts not against a wall and with the bottom not required;
 * the confirm sheet sets both for the manifest. Null when the sizes are partly filled or out of range. */
export function guidedFormOf(input: GuidedFormInput): GuidedCaptureForm | null {
  const texts = [input.width, input.depth, input.height];
  let declared: ProductCaptureSize | null = null;
  if (texts.some((text) => text.trim() !== '')) {
    const [w, d, h] = texts.map(cm);
    if (w == null || d == null || h == null) return null;
    declared = { width: w / 100, depth: d / 100, height: h / 100 };
  }
  const hint = input.hint.trim().slice(0, 200);
  return { templateId: PROVISIONAL_TEMPLATE_ID, declared, againstWall: false, bottomVisible: false,
    materialHints: hint ? { [GENERAL_HINT_KEY]: hint } : {}, declaredUnseen: [] };
}

/**
 * OC-15 P2 §8.3: the start of a new capture. The vendor build goes on without a template from the start (`templateNone`:
 * no recognise call, no template chips) and in "both" (`captureMode`: no mode chips, never "Çevirdim"; turning the
 * product stays allowed), in the native options and in the controller's start alike. The test build is unchanged.
 */
export function guidedNewStart(build: GuidedCaptureBuild | null, form: GuidedCaptureForm): { start: GuidedStart; form: GuidedCaptureForm } {
  const start: GuidedStart = { templateId: form.templateId, templateConfirmed: false, againstWall: form.againstWall, bottomVisible: form.bottomVisible };
  if (build !== 'vendor') return { start, form };
  return { start: guidedStartFor(build, start), form: { ...form, templateNone: true, captureMode: 'both' } };
}

/**
 * OC-15 P2 §8.3: every run's controller start in the vendor build (new, resumed, appended, retried): an undecided template
 * goes on without one (no recognise call, no template chips) and a start without a mode is "both" (no mode chips); a
 * draft's own mode stands (the native header keeps it). A confirmed template stands too. The test build is unchanged.
 */
export function guidedStartFor(build: GuidedCaptureBuild | null, start: GuidedStart): GuidedStart {
  if (build !== 'vendor') return start;
  return { ...start, ...(start.templateConfirmed ? {} : { templateNone: true }), captureMode: start.captureMode ?? 'both' };
}

type GuidedAiDeps = Pick<GuidedControllerDeps, 'aiImage' | 'recognise' | 'guideAi'>;
/** OC-15 P2 §8.3: the controller's AI deps: none in the vendor build (no AI call at all, CLO (c)), every run alike. */
export function guidedAiDeps(build: GuidedCaptureBuild | null, deps: Required<GuidedAiDeps>): GuidedAiDeps {
  return build === 'vendor' ? {} : deps;
}

/** OC-12 §12 P2.3: the templates whose underside shows (on legs or a cantilever frame, open under the seat). */
export const LEGGED_TEMPLATES: ReadonlySet<string> = new Set(['four_leg_chair', 'cantilever_chair', 'cantilever_chair_v2', 'armchair']);

/**
 * OC-12 §12 P2.3: "Altı görünüyor" inferred from the recognised template: a legged one, unless the AI said otherwise
 * (it named a plinth, or an armchair without legs). Null parts: the AI named none (the template stands), except for an
 * armchair (the spec's "armchair with legs"): without leg evidence it is unknown (null: the sheet asks yes/no).
 */
export function inferBottomVisible(templateId: string | null, aiParts: readonly string[] | null): boolean | null {
  // OC-14 template optional: no template (never the header's placeholder): unknown, the sheet asks.
  if (templateId === null) return null;
  if (!LEGGED_TEMPLATES.has(templateId)) return false;
  if (aiParts === null) return templateId === 'armchair' ? null : true;
  if (aiParts.includes('plinth')) return false;
  return templateId !== 'armchair' || aiParts.includes('leg');
}

/** OC-12 §12 P2.3: the sheet's answers. */
export type ConfirmedFacts = { againstWall: boolean; bottomVisible: boolean };
/** The sheet's prefill: each inferred value, or null (unknown: asked as a plain yes/no). */
export type InferredFacts = { againstWall: boolean | null; bottomVisible: boolean | null };

/**
 * OC-12 §12 P2.3: the manifest with the sheet's answers, as the form's were before: `againstWall`, `bottomVisible`, and
 * against a wall the back in `declaredUnseen` (a back labelled there otherwise, not shot at the cap, stays).
 */
export function confirmedManifest(manifest: ProductCaptureManifest, facts: ConfirmedFacts): ProductCaptureManifest {
  const declaredUnseen = facts.againstWall && !manifest.declaredUnseen.includes('back') ? [...manifest.declaredUnseen, 'back' as const] : manifest.declaredUnseen;
  return { ...manifest, againstWall: facts.againstWall, bottomVisible: facts.bottomVisible, declaredUnseen };
}

const sizeCm = (metres: number) => String(Math.round(metres * 100));

/**
 * OC-12 §12 P2.3: the one sheet after the scan, before the skeleton request: the measured size and the two questions, each
 * prefilled with its inferred value and a "Düzelt" toggle; an unknown value is a plain yes/no. "Onayla ve ölç" sends.
 */
export function ConfirmSheet({ size, inferred, onConfirm }: { size: ProductCaptureSize | null; inferred: InferredFacts; onConfirm: (facts: ConfirmedFacts) => void }) {
  const { t } = useTranslation();
  const [values, setValues] = useState<InferredFacts>(inferred);
  const question = (key: 'againstWall' | 'bottomVisible', textKey: string) => {
    const value = values[key];
    const set = (next: boolean) => setValues({ ...values, [key]: next });
    return <View key={key} testID={`guided-confirm-${key}`} style={{ gap: spacing[2] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t(textKey)}{value === null ? '' : ` ${t(value ? 'objectCapture.guided.confirm.yes' : 'objectCapture.guided.confirm.no')}`}</Text>
      {inferred[key] === null
        ? <View style={{ flexDirection: 'row', gap: spacing[2] }}>
          <Button testID={`guided-confirm-${key}-yes`} size="sm" variant={value === true ? 'primary' : 'secondary'} onPress={() => set(true)}>{t('objectCapture.guided.confirm.yes')}</Button>
          <Button testID={`guided-confirm-${key}-no`} size="sm" variant={value === false ? 'primary' : 'secondary'} onPress={() => set(false)}>{t('objectCapture.guided.confirm.no')}</Button>
        </View>
        : <Button testID={`guided-confirm-${key}-fix`} size="sm" variant="secondary" onPress={() => set(!value)}>{t('objectCapture.guided.confirm.fix')}</Button>}
    </View>;
  };
  const ready = values.againstWall !== null && values.bottomVisible !== null;
  return <Card testID="guided-confirm-sheet" style={{ gap: spacing[3] }}>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.guided.confirm.title')}</Text>
    <Text testID="guided-confirm-size" maxFontSizeMultiplier={MAX_FONT_SCALE}>{size
      ? t('objectCapture.guided.confirm.size', { width: sizeCm(size.width), depth: sizeCm(size.depth), height: sizeCm(size.height) })
      : t('objectCapture.guided.confirm.noSize')}</Text>
    {question('againstWall', 'objectCapture.guided.confirm.wall')}
    {question('bottomVisible', 'objectCapture.guided.confirm.bottom')}
    <Button testID="guided-confirm-send" disabled={!ready}
      onPress={() => { if (values.againstWall !== null && values.bottomVisible !== null) onConfirm({ againstWall: values.againstWall, bottomVisible: values.bottomVisible }); }}>
      {t('objectCapture.guided.confirm.confirm')}</Button>
  </Card>;
}

/** OC-12 §12 I4: a failed card's append asks for this many new stills at most (capped by the frames left). */
export const FAILED_APPEND_STILLS = 4;

/**
 * Device test 2: the skeleton and submit requests' diagnostics line (the test build's file): the outcome, the time and on a
 * failure its code, HTTP status and short reason (never a URL, a token or a body).
 */
async function timed<T>(kind: 'skeleton' | 'submit', run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const ms = () => Math.max(0, Math.round(Date.now() - started));
  try {
    const value = await run();
    appendGuidedDiagnostics({ event: 'request', kind, ok: true, ms: ms() });
    return value;
  } catch (error) {
    appendGuidedDiagnostics({ event: 'request', kind, ok: false, ms: ms(), code: guidedErrorCode(error, 'UNKNOWN'), ...failureFacts(error) });
    throw error;
  }
}

/** The AI answers in the app's language (its product name is shown on the line). */
const aiLocale = (): 'tr' | 'en' => (i18n.language?.startsWith('en') ? 'en' : 'tr');

type Running = { start: GuidedStart; hints: Record<string, string>; declared: ProductCaptureSize | null };

/** A resumed or appended draft's start: its template (confirmed or not), its form answers and its stored stills. */
export function draftRunning(draft: ProductCaptureDraft): Running {
  return {
    start: { templateId: draft.templateId, templateConfirmed: draft.templateConfirmed, againstWall: draft.againstWall, bottomVisible: draft.bottomVisible,
      sizeConfirmed: draft.sizeConfirmed,
      // OC-14 template optional: a draft going on without a template resumes so (no name call, no template's parts).
      ...(draft.templateNone ? { templateNone: true } : {}),
      // Flow v3 review (finding 7): the start choice the draft kept.
      ...(draft.captureMode ? { captureMode: draft.captureMode } : {}),
      // §21.2/§21.3: a stored still keeps its label, its turn-mode yaw and (flow v3 review) its turn epoch.
      stills: draft.frames.map((f) => ({ index: f.index, role: f.role, sharpness: f.sharpness, mask: f.mask !== null, transform: f.transform,
        face: f.face ?? null, faceConfidence: f.faceConfidence ?? null, productYaw: f.productYaw ?? null, turnEpoch: f.turnEpoch ?? null })),
      // OC-12 P2 review I3: the draft's dropped sides (native setDropped replaces the list: a run started without them
      // would wipe them at its first drop).
      dropped: [...(draft.droppedRequests ?? [])] },
    hints: draft.materialHints, declared: draft.declared,
  };
}

/**
 * OC-12 §12 I4: a failed card's append: the draft's start asking for `stills` new stills, with the sides the capture
 * dropped (its `droppedRequests`, `draftRunning`) kept dropped. P2 review B2: the mode is the whole capture's
 * `captureMode` (the server fuses a turned capture by it), so a turned capture ("turn" or "both", or none stored: the
 * host's default) appends in "both" (walk directions, its earlier turned stills still fused); only a walked one in "walk".
 */
export function failedAppendRunning(draft: ProductCaptureDraft, stills: number): Running {
  const running = draftRunning(draft);
  return { ...running, start: { ...running.start, captureMode: draft.captureMode === 'walk' ? 'walk' : 'both', appendStills: stills } };
}

/**
 * OC-15 P2 §8.2: the route. The vendor build opens the capture only as its entry does (`guidedEntryShown`: an approved
 * vendor, its sentences released, a LiDAR iPhone), so a deep link cannot pass the rule-29 hold; the test build as before.
 */
export function GuidedCaptureScreen() {
  return guidedCaptureBuild() === 'vendor' ? <VendorGuidedCapture /> : <GuidedCaptureFlow />;
}

function VendorGuidedCapture() {
  const vendor = useVendorMe();
  if (!vendor.data && vendor.isLoading) return <Screen><Spinner /></Screen>;
  if (!guidedEntryShown(vendor.data?.status)) return <Redirect href="/" />;
  return <GuidedCaptureFlow />;
}

function GuidedCaptureFlow() {
  const { t } = useTranslation();
  // OC-15 P2 §3.1: the vendor build's stills go to the photo model (the PRODUCT_PHOTOS grant, version 2 or later).
  const consent = useObjectCaptureConsent({ purpose: guidedCaptureBuild() === 'vendor' ? 'productPhotos' : 'scanFrames' });
  const ownerKey = consent.userId;
  // §20.2: the capture starts with the bottom not required (seeing it needs the phone held low, from 15° below the box
  // centre); §12 P2.3: the sheet after the scan sets "bottom visible" for the manifest.
  const [input, setInput] = useState<GuidedFormInput>({ width: '', depth: '', height: '', hint: '' });
  // OC-12 §12 P2.3: the last run's inferred wall and bottom, the sheet while it is open, and each capture's answers (a
  // re-measure after an append keeps them: one sheet per capture).
  const inferredFor = useRef<{ captureId: string; facts: InferredFacts } | null>(null);
  /** OC-14 template optional: the last finished capture that went on without a template (no measuring card for it). */
  const noTemplateRun = useRef<string | null>(null);
  const confirmedFor = useRef(new Map<string, ConfirmedFacts>());
  const lastRecorder = useRef<CaptureRecorder | null>(null);
  const [confirming, setConfirming] = useState<{ captureId: string; size: ProductCaptureSize | null; inferred: InferredFacts } | null>(null);
  const [drafts, setDrafts] = useState<ProductCaptureEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const runInFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [skeleton, setSkeleton] = useState<SkeletonResult | null>(null);
  const [skeletonError, setSkeletonError] = useState<string | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  // Review finding 2: the measurement of the latest capture only. A new capture or a newer measurement makes an older
  // reply stale, and a stale reply is dropped (it never shows under another capture).
  const measurement = useRef(0);
  // The measured capture, its preview model and whether the preview is open (the card's actions).
  const [measured, setMeasured] = useState<string | null>(null);
  // §21.5: the measured capture's template and still count (the card's title).
  const [measuredFacts, setMeasuredFacts] = useState<{ templateId: ProductCaptureTemplateId; frameCount: number } | null>(null);
  const [model, setModel] = useState<Uint8Array | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const appending = useRef(false);
  // Wave 1 review: the finished captures an append reopened. Their folder may hold an append draft next to the manifest;
  // it is never a draft row (its "Sil" would delete the finished capture).
  const appended = useRef(new Set<string>());
  // Flow v3 review (finding 9): the labels the guided runs of the measured capture decided (an append's run adds to them);
  // the skeleton and submit requests carry them, so a label decided after the host ended is not lost.
  const decidedLabels = useRef<{ captureId: string; labels: Map<number, ProductCaptureFrameLabel> } | null>(null);
  const labelsFor = (captureId: string): ProductCaptureFrameLabel[] =>
    decidedLabels.current?.captureId === captureId ? [...decidedLabels.current.labels.values()] : [];
  // The last launch, for "Tekrar dene" after a failure (§19).
  const lastRun = useRef<{ running: Running; launch: (options: GuidedStartOptions) => Promise<GuidedCaptureResult> } | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [submitLine, setSubmitLine] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // OC-15 P2 §8.2: the test build or the vendor build (the vendor entry waits for its sentences, VendorOverview).
  const build = guidedCaptureBuild();
  const enabled = build !== null && isProductDepthCaptureSupported() && guidedCaptureAvailable();

  const refresh = useCallback(async () => {
    if (!ownerKey) return;
    const rows = await listProductDepthCaptures(ownerKey).catch(() => []);
    if (mounted.current) setDrafts(rows.filter((row) => row.status === 'draft' && !appended.current.has(row.captureId)));
  }, [ownerKey]);
  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);

  if (!enabled) return <Redirect href="/" />;

  const measure = async (captureId: string) => {
    const source = productCaptureFileSource();
    // OC-15 P2 §7: the vendor build has no confirm sheet, no skeleton request and no card.
    if (!ownerKey || !source || build === 'vendor') return;
    const id = ++measurement.current;
    const current = () => mounted.current && measurement.current === id;
    // OC-14 template optional: a capture that went on without a template shows no measuring card (it is never measured).
    setSkeleton(noTemplateRun.current === captureId ? null : runningSkeleton()); setSkeletonError(null); setMeasured(captureId); setModel(null);
    setPreviewOpen(false); setSubmitLine(null);
    setMeasuredFacts(null); setRequestFailed(false); setConfirming(null);
    try {
      const manifest = await readProductDepthManifest(ownerKey, captureId);
      if (!manifest) throw new Error('MANIFEST_INVALID');
      if (current()) setMeasuredFacts({ templateId: manifest.templateId, frameCount: manifest.frames.length });
      // §20.1: a capture finished before its template was confirmed (the placeholder still in its manifest) is not
      // measured: the fit needs the product's template. A manifest from before §20 has no flag and is measured.
      // OC-14 template optional: one that went on without a template (`templateNone`) gets the confirm sheet, then no
      // request and no card (owner answers d, e).
      const none = manifest.templateNone === true;
      if (manifest.templateConfirmed === false && !none) {
        if (current()) { setSkeleton(null); setSkeletonError(t('objectCapture.guided.result.notMeasured')); }
        return;
      }
      // OC-12 §12 P2.3: the first measure of a capture waits for the sheet (its answers then go with every request).
      const facts = confirmedFor.current.get(captureId);
      if (!facts) {
        const known = inferredFor.current?.captureId === captureId ? inferredFor.current.facts : null;
        if (current()) {
          setSkeleton(null);
          setConfirming({ captureId, size: manifest.box?.size ?? null,
            inferred: known ?? { againstWall: null, bottomVisible: inferBottomVisible(none ? null : manifest.templateId, null) } });
        }
        return;
      }
      // OC-14 template optional: never sent to the skeleton (the server would read the placeholder as the template).
      if (none) { if (current()) setSkeleton(null); return; }
      const labelled = manifestWithLabels(confirmedManifest(manifest, facts), labelsFor(captureId));
      const answer = await timed('skeleton', async () => requestSkeleton(labelled, await source(ownerKey, captureId)));
      if (current()) { setSkeleton(answer.result); setModel(answer.model); }
    } catch {
      // §23 P1.6: the request itself failed (no server answer): its own line, not the card's failed-run sentence.
      if (current()) { setSkeleton(runningSkeleton('failed')); setRequestFailed(true); setSkeletonError(t('objectCapture.skeleton.requestFailed')); }
    }
  };

  /** `appendOf`: the finished capture this run appends one still to (the card's photo request). */
  /**
   * `knownId`: the capture's id when it is known before the start (a resume or an append; OC-12 P2.5's recorder sends
   * from the first event, else it buffers until the start resolves).
   */
  const run = async (running: Running, launch: (options: GuidedStartOptions) => Promise<GuidedCaptureResult>, appendOf?: string, knownId?: string) => {
    if (runInFlight.current) return;
    runInFlight.current = true;
    // OC-12 P2.5: recorded only on the test stack with the capture AI test route known on (recording.ts).
    const startOptions = ownerKey ? await recordingStartOption(ownerKey).catch((): GuidedStartOptions => ({})) : {};
    const recorder = new CaptureRecorder(ownerKey ?? '', knownId ?? appendOf ?? null, startOptions.record === true);
    lastRecorder.current = recorder;
    const aiIndex = new Map<string, number>();
    const aiStills = (images: readonly { uri: string }[]) => images.map((image) => aiIndex.get(image.uri) ?? -1);
    const noteAi = (error: unknown | null) => { if (ownerKey) void noteCaptureAiRoute(ownerKey, captureAiRouteOutcome(error)); };
    const answered = <T extends { answer: unknown; usd?: unknown; ms?: unknown }>(kind: 'recognise' | 'guide', stills: number[], call: Promise<T>): Promise<T> =>
      call.then((reply) => {
        noteAi(null);
        // Review M2: never the AI's product label or free text (`product`, `reason`).
        recorder.event('ai_answer', { kind, stills, ok: true, answer: recordedAnswer(reply.answer), usd: reply.usd, ms: reply.ms });
        return reply;
      }, (error: unknown) => {
        noteAi(error);
        recorder.event('ai_answer', { kind, stills, ok: false, code: captureAiErrorCode(error) });
        throw error;
      });
    // Wave 1 review: an append is never relaunched by "Tekrar dene" (a new photo request prepares a new append draft).
    lastRun.current = appendOf ? null : { running, launch };
    setBusy(true); setError(null); setCanRetry(false); setResult(null); setSkeleton(null); setSkeletonError(null); setMeasured(null); setModel(null); setPreviewOpen(false);
    setConfirming(null);
    measurement.current += 1;
    // Pending AI answers can still decide labels after native capture ends. Only the active run can write to the host.
    let nativeActive = true;
    const controller = new GuidedController(guidedStartFor(build, running.start), {
      t: (key, options) => t(key, options), hints: running.hints, declared: running.declared, now: () => Date.now(),
      setLine: (line, progress, notShotEnabled, choices, dial) => {
        if (nativeActive) void setGuidedLine(line, progress, notShotEnabled, choices, dial ?? null).catch(() => undefined);
      },
      setNotShot: async (targets) => { if (nativeActive) await setGuidedNotShot(targets); },
      capture: async (request) => { if (nativeActive) return captureGuidedStill(request); return null; },
      log: (fields) => appendGuidedDiagnostics(fields),
      record: (event, fields) => recorder.event(event, fields),
      setTemplate: async (id) => nativeActive && setGuidedTemplate(id),
      setNoTemplate: async () => nativeActive && setGuidedNoTemplate(),
      setUnseen: async (sides) => nativeActive && setGuidedUnseen(sides),
      end: async (kind) => nativeActive && endGuidedCapture(kind),
      setTurnMode: async (mode) => nativeActive && setGuidedTurnMode(mode),
      setTurned: async (delta, replace) => nativeActive && setGuidedTurned(delta, replace),
      setDropped: async (sides) => nativeActive && setGuidedDropped(sides),
      setFrameLabel: async (index, face, confidence) => nativeActive && setGuidedFrameLabel(index, face, confidence),
      ...guidedAiDeps(build, {
        aiImage: async (index) => {
          if (!nativeActive) throw new Error('NOT_READY');
          const image = await prepareGuidedAiImage(index);
          aiIndex.set(image.uri, index);
          return image;
        },
        recognise: (images, hints, confirmedSize) => {
          // P2.5: the request's summary only (never the image bytes or the hints' text).
          const stills = aiStills(images);
          recorder.event('ai_request', { kind: 'recognise', stills, hintKeys: Object.keys(hints), confirmedSize, parts: controller.parts, labels: controller.labels });
          return answered('recognise', stills, requestRecognise(images, hints, confirmedSize, aiLocale()));
        },
        guideAi: (image, coverage, parts, product) => {
          const stills = aiStills([image]);
          recorder.event('ai_request', { kind: 'guide', stills, coverage: { sidesSeen: [...coverage.sidesSeen], partsSeen: [...coverage.partsSeen] }, parts: [...parts], named: product !== null && product !== '' });
          return answered('guide', stills, requestGuide(image, coverage, parts, product, aiLocale()));
        },
      }),
    });
    const unsubscribe = subscribeGuidedCapture((body) => {
      const raw = body && typeof body === 'object' ? body as { timestamp?: unknown; captureId?: unknown } : null;
      recorder.signal(raw?.timestamp);
      // A recording host puts the capture's id in its signals: the buffered events go at once (else at the start's end).
      if (typeof raw?.captureId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw.captureId)) recorder.setCaptureId(raw.captureId);
      controller.onSignals(body);
    }, (action, detail) => controller.onAction(action, detail));
    const detachNative = () => {
      if (!nativeActive) return;
      nativeActive = false;
      unsubscribe();
    };
    try {
      const outcome = await launch(startOptions).finally(detachNative);
      if (outcome.status !== 'cancelled') recorder.setCaptureId(outcome.captureId);
      recorder.event('end', { status: outcome.status, ...(outcome.status !== 'cancelled' ? { frameCount: outcome.frameCount, endReason: outcome.endReason } : {}) });
      if (!mounted.current) return;
      // Wave 1 review: an append that ends paused or cancelled leaves the finished capture as it was. Its card comes back
      // (measured again); a paused one says the request takes a new still, not a resume.
      if (appendOf && outcome.status !== 'finished') {
        setResult(outcome.status === 'paused' ? t('objectCapture.skeleton.appendPaused') : t('objectCapture.guided.result.cancelled'));
        void measure(appendOf);
        return;
      }
      // §19: a capture kept as paused because its manifest or draft could not be written says so, with the code.
      const storage = outcome.status === 'paused' && outcome.endReason === 'storage';
      setResult(outcome.status === 'cancelled' ? t('objectCapture.guided.result.cancelled')
        : t(`objectCapture.guided.result.${storage ? 'pausedStorage' : outcome.status}`, { count: outcome.frameCount }));
      if (outcome.status === 'finished') {
        // Flow v3 review (finding 9): an AI answer still out may label a still; it gets its 4 s, then the labels go with
        // the request. Round 2 (M2): the card shows "measuring" from now, and the run stays busy through the wait (no new
        // run, resume or append can start in it), so the finished capture's measurement is never dropped.
        // OC-14 template optional: a capture without a template shows no measuring card (owner answer e: the result line).
        const none = controller.template.none;
        noTemplateRun.current = none ? outcome.captureId : null;
        if (productCaptureFileSource() && !none) { setMeasured(outcome.captureId); setSkeleton(runningSkeleton()); setSkeletonError(null); }
        await controller.settled(GUIDE_WAIT_MS);
        const previous = decidedLabels.current?.captureId === outcome.captureId ? decidedLabels.current.labels : new Map<number, ProductCaptureFrameLabel>();
        for (const label of controller.frameLabels) previous.set(label.index, label);
        decidedLabels.current = { captureId: outcome.captureId, labels: previous };
        // OC-12 §12 P2.3: the wall from the host's depth (null: unknown) and the bottom from the recognised template.
        inferredFor.current = { captureId: outcome.captureId, facts: { againstWall: controller.wallBehind,
          bottomVisible: inferBottomVisible(controller.template.confirmed ? controller.template.id : null, controller.aiPartsNamed) } };
        if (mounted.current) void measure(outcome.captureId);
      }
    } catch (failure) {
      if (mounted.current) {
        setError(guidedCaptureErrorMessage(failure));
        // Wave 1 review: an interrupted append restores the finished capture's card; the request takes a new still.
        if (appendOf) { setResult(t('objectCapture.skeleton.appendPaused')); void measure(appendOf); } else setCanRetry(true);
      }
    } finally {
      detachNative();
      runInFlight.current = false;
      if (mounted.current) { setBusy(false); void refresh(); }
    }
  };

  const form = guidedFormOf(input);
  const start = () => {
    if (!ownerKey || !form) return;
    const next = guidedNewStart(build, form);
    void run({ start: next.start, hints: form.materialHints, declared: form.declared }, (options) => startGuidedCapture(ownerKey, next.form, options));
  };
  // The card's one request for a photo: the measured (finished) capture takes one more still in its own world frame,
  // then is measured again (the run's `finished` outcome). Earlier frames stay as they are.
  const appendSource = productCaptureAppendSource();
  /** `failed`: §12 I4, the failed card's append (N new stills walking round, the dropped sides kept); else one still. */
  const requestPhoto = async (failed = false) => {
    // One append at a time: a second tap while one is being prepared does nothing (it would clear the first's outcome).
    if (!ownerKey || !measured || !appendSource || appending.current || runInFlight.current) return;
    const captureId = measured;
    // Wave 1 review: a capture with the most stills takes no more (the native code would not say why).
    if ((measuredFacts?.frameCount ?? 0) >= PRODUCT_CAPTURE_MAX_FRAMES) { setSkeletonError(t('objectCapture.skeleton.appendFailed.full')); return; }
    appending.current = true;
    try {
      appended.current.add(captureId);
      await appendSource(ownerKey, captureId);
      const draft = await readProductCaptureDraft(ownerKey, captureId);
      // A prepared append whose draft does not read back is not a missing AR map: its own code, the generic line.
      if (!draft) throw Object.assign(new Error('DRAFT_UNREADABLE'), { code: 'DRAFT_UNREADABLE' });
      const left = PRODUCT_CAPTURE_MAX_FRAMES - (measuredFacts?.frameCount ?? draft.frames.length);
      // OC-14 §4: the card's append asks the card's side (the controller asks it in walk mode only).
      const asked = !failed && skeleton?.stage === 'done' ? singleRequest(skeleton) : null;
      const single = draftRunning(draft);
      const running = failed ? failedAppendRunning(draft, Math.max(1, Math.min(FAILED_APPEND_STILLS, left)))
        : asked?.kind === 'photo' ? { ...single, start: { ...single.start, appendSide: asked.side } } : single;
      void run(running, (options) => resumeGuidedCapture(ownerKey, captureId, options), captureId);
    } catch (failure) {
      if (mounted.current) setSkeletonError(appendFailureMessage(failure));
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
      // P2 review I1: the sheet's answers go with the submit as with the skeleton request.
      const facts = confirmedFor.current.get(measured);
      const sent = manifestWithLabels(facts ? confirmedManifest(manifest, facts) : manifest, labelsFor(measured));
      const stored = await timed('submit', async () => submitCapture(sent, await source(ownerKey, measured)));
      if (mounted.current) setSubmitLine(t('objectCapture.skeleton.submitted', { date: stored.expiresAt.slice(0, 10) }));
    } catch (error) {
      const code = error instanceof SkeletonRequestError ? error.code : '';
      if (mounted.current) setSubmitLine(t(code === 'SUBMIT_NOT_OPEN' || code === 'NOT_FOUND' ? 'objectCapture.skeleton.submitNotOpen' : 'objectCapture.skeleton.submitFailed'));
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };

  const resume = async (entry: ProductCaptureEntry) => {
    if (!ownerKey || runInFlight.current) return;
    const draft = await readProductCaptureDraft(ownerKey, entry.captureId).catch(() => null);
    if (!draft) { setError(t('objectCapture.errors.notFound')); return; }
    void run(draftRunning(draft), (options) => resumeGuidedCapture(ownerKey, entry.captureId, options), undefined, entry.captureId);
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

  return <Screen scroll keyboardInsets>
    <AppBar title={t('objectCapture.guided.title')} back safeArea={false} />
    <View testID="guided-capture" style={{ gap: spacing[4] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.guided.entryHint')}</Text>
      {consent.state === 'loading' && <Spinner />}
      {consent.state === 'ask' && consent.text && <ConsentCard testID="guided-capture-consent" text={consent.text} busy={consentBusy} error={null}
        labels={{ checkbox: t('objectCapture.consent.checkbox'), grant: t('objectCapture.consent.grant'),
          decline: t('objectCapture.consent.decline'), draft: t('objectCapture.consent.draft') }}
        onGrant={() => { void answerConsent(true); }} onDecline={() => { void answerConsent(false); }} />}
      {/* OC-15 P2 §3.3: declined or off: one line and "İzin ver" (forgets the decline and reads the account again). */}
      {(consent.state === 'declined' || consent.state === 'off') && <Card testID="guided-consent-needed" style={{ gap: spacing[3] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.consent.needed')}</Text>
        {/* No button when a tap cannot change it (feature dark, text not grantable, photos before version 2). */}
        {!consent.blocked && <Button testID="guided-consent-give" size="sm" variant="secondary" disabled={consentBusy}
          onPress={() => { void consent.undecline(); }}>{t('objectCapture.consent.rowGive')}</Button>}
      </Card>}
      {consent.state === 'granted' && <>
        <Card style={{ gap: spacing[3] }}>
          <Text testID="guided-form-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.guided.formNote')}</Text>
          {label('objectCapture.guided.size')}
          {(['width', 'depth', 'height'] as const).map((key) => <Field key={key} testID={`guided-size-${key}`} label={t(`objectCapture.guided.${key}`)}
            keyboardType="decimal-pad" value={input[key]} onChangeText={(text) => setInput({ ...input, [key]: text })} />)}
          {!form && <ErrorText testID="guided-size-error" style={{ color: colors.danger }}>{t('objectCapture.guided.sizeInvalid')}</ErrorText>}
          <Field testID="guided-hint" label={t('objectCapture.guided.hint')} value={input.hint} maxLength={200}
            onChangeText={(hint) => setInput({ ...input, hint })} />
          <Button testID="guided-start" accessibilityLabel={t('objectCapture.guided.start')} loading={busy} disabled={!form || busy}
            onPress={start}>{t('objectCapture.guided.start')}</Button>
        </Card>
        {drafts.length > 0 && <Card testID="guided-drafts" style={{ gap: spacing[3] }}>
          {label('objectCapture.guided.drafts')}
          {drafts.map((entry) => <View key={entry.captureId} style={{ gap: spacing[2] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.guided.draftRow', { template: entry.templateNone ? t('objectCapture.guided.otherProduct')
              : t(`objectCapture.guided.templates.${entry.templateId}`), frames: entry.frameCount })}</Text>
            <View style={{ flexDirection: 'row', gap: spacing[2] }}>
              <Button testID={`guided-resume-${entry.captureId}`} size="sm" disabled={busy} onPress={() => { void resume(entry); }}>{t('objectCapture.guided.resume')}</Button>
              <Button testID={`guided-delete-${entry.captureId}`} size="sm" variant="secondary" disabled={busy} onPress={() => { void remove(entry); }}>{t('objectCapture.guided.delete')}</Button>
            </View>
          </View>)}
        </Card>}
      </>}
      {result && <Text testID="guided-result" maxFontSizeMultiplier={MAX_FONT_SCALE}>{result}</Text>}
      {confirming && <ConfirmSheet key={confirming.captureId} size={confirming.size} inferred={confirming.inferred} onConfirm={(facts) => {
        confirmedFor.current.set(confirming.captureId, facts);
        // P2.5: the confirm sheet's answers into the capture's recording (its run's recorder; none when not recorded).
        lastRecorder.current?.eventFor(confirming.captureId, 'confirm', { ...facts, inferred: { ...confirming.inferred } });
        setConfirming(null);
        void measure(confirming.captureId);
      }} />}
      {skeleton && <SkeletonResultCard result={skeleton} templateId={measuredFacts?.templateId ?? null} frameCount={measuredFacts?.frameCount ?? null}
        failedReasonShown={!requestFailed} hasModel={model !== null} onPreview={model ? () => setPreviewOpen(true) : undefined}
        onSubmit={skeleton.stage === 'done' && skeleton.templateMatch && measured && !submitting ? () => { void submitMeasured(); } : undefined}
        onRequest={appendSource && measured && (skeleton.stage === 'done' ? singleRequest(skeleton)?.kind === 'photo' : failedCard(skeleton)?.append === true)
          ? () => { void requestPhoto(skeleton.stage === 'failed'); } : undefined}
        // P2 review I2: no "Ekibe gönder" yet. The submit route takes only a done, matching capture (409 SUBMIT_NOT_READY
        // otherwise); until a team-review route exists (an owner/CLO decision) the card says so in one sentence.
        onTeamSend={undefined} />}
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
