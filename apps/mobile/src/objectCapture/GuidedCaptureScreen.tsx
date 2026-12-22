import { unwrap } from '@keyif/api-client';
import type { CapturePhotoSlot } from '@keyif/scene-schema';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Text, View } from 'react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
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
  guidedCaptureBuild, productCaptureFileSource, productCaptureStillSource, productDepthCaptureEnabled, type GuidedCaptureBuild,
  PRODUCT_CAPTURE_MAX_FRAMES, readProductCaptureDraft, readProductDepthManifest, type ProductCaptureDraft, type ProductCaptureEntry, type ProductCaptureFrameLabel,
  type ProductCaptureManifest, type ProductCaptureSize, type ProductCaptureStill, type ProductCaptureTemplateId,
} from './depthCapture';
import {
  getCaptureProduct, isPendingCaptureProduct, isStartedCaptureProduct, isUploadedCaptureProduct, listCaptureProducts, markCaptureSetUploaded, markCaptureStarted, removeCaptureProduct, setCaptureProduct,
  type CaptureProductBinding,
} from './captureProduct';
import { poseFromPosition } from './coverage';
import { readCaptureAiCalls, readCaptureViews, removeCaptureViews, saveCaptureViews, type CaptureViews } from './captureViews';
import { sharpnessFloor } from './guidance';
import { viewOfFrame, type ViewSlot } from './views';
import { GuidedProductStep, scannableProducts } from './GuidedProductStep';
import { isScanId, listedSizeCm, type ScanProduct } from './model';
import {
  cannotStartAny, failedReasonAction, failedRunAction, getPhotoModelRun, getPhotoSet, isOpenRun, isPollingStatus, offersEngineChoice, pendingRowAction, PHOTO_MODEL_LIVE_STATUSES, pollPhotoModel, startEngine, startPriceOf, runIsOurs,
  appendPhotoSet, startHintOf, startPhotoModel, transientRead, uploadPhotoSet, type FailedAction, type PhotoModelCredits, type PhotoModelEngine, type PhotoModelRun, type PhotoModelState, type StartPrice, type StartResult,
} from './photoModel.api';
import {
  DETAILED_ENGINE_SENTENCES_RELEASED, PRODUCT_PHOTO_LIBRARY_ONLY_SENTENCES_RELEASED, PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED, PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED,
  PHOTO_MODEL_LATER_SENTENCES_RELEASED, VENDOR_CREDIT_SENTENCES_RELEASED, VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED,
} from './unreadSentences';
import {
  cameraStillsShown, LIBRARY_PHOTO_MAX, libraryEntryShown, libraryEntryWording, librarySetMode, libraryPhotosAvailable, newLibraryId, photoEntryShown,
  pickLibraryPhotos, takeCameraPhoto, type LibrarySetMode,
} from './libraryPhotos';
import { PhotoCredits } from './PhotoCredits';
import { PhotoModelResult, photoModelPanelPath, photoModelReasonLine, photoModelRunLines, photoModelWaitLine } from './PhotoModelResult';
import { vendorModelHref } from './VendorModelRow';
import { PhotoReviewSection } from './PhotoReviewSection';
import {
  appendUploadRules, choosePhotoSlot, initialPhotoChoices, isLibraryIndex, LIBRARY_INDEX_BASE, PHOTO_UPLOAD_MAX, photoUploadState, selectedPhotos, SET_UPLOAD_RULES,
  type PhotoChoice, type PhotoStill, type PhotoUploadRules,
} from './photoSlots';
import { useScanProducts } from './products.api';
import { requestGuide, requestRecognise } from './captureAi';
import {
  appendGuidedDiagnostics, captureGuidedStill, guidedCaptureAvailable, guidedCaptureErrorMessage, prepareGuidedAiImage, resumeGuidedCapture,
  setGuidedFrameLabel, setGuidedLine, setGuidedNoTemplate, setGuidedTemplate, setGuidedTurnMode, startGuidedCapture, subscribeGuidedCapture,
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
/** OC-36: how often the open runs listed on the form are read again while one is being made. */
const OPEN_RUN_READ_MS = 15_000;
type OpenRun = { name: string; captureId: string | null; run: PhotoModelRun };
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
 * OC-24: the material hint a photo-model start sends for a capture: the form's general hint first, then any part's hint
 * as "part: hint" (a capture made with a template), one line (`startHintOf` caps it); null without one.
 */
export function materialHintOf(hints: Readonly<Record<string, string>> | null | undefined): string | null {
  if (!hints) return null;
  const general = hints[GENERAL_HINT_KEY];
  const parts = Object.entries(hints).filter(([part]) => part !== GENERAL_HINT_KEY).map(([part, hint]) => `${part.replace(/_/g, ' ')}: ${hint}`);
  return startHintOf([...(general ? [general] : []), ...parts].join('; '));
}

/** OC-24: the capture's material hint from its saved manifest; null when the manifest cannot be read. */
async function captureHintOf(ownerKey: string, captureId: string): Promise<string | null> {
  const manifest = await readProductDepthManifest(ownerKey, captureId).catch(() => null);
  return materialHintOf(manifest?.materialHints);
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

/** OC-15 P2 §2: the product a capture is for, as the screen holds it (its listed size in cm, null when it has none). */
export type GuidedProduct = { id: string; name: string; listed: { width: number; depth: number; height: number } | null };
export const guidedProductOf = (product: ScanProduct): GuidedProduct => ({ id: product.id, name: product.name, listed: listedSizeCm(product) });
/** The form's size fields from a listed size (cm, the app's decimal comma). */
export const sizeInputOf = (listed: GuidedProduct['listed']): Pick<GuidedFormInput, 'width' | 'depth' | 'height'> => {
  const text = (value: number | undefined) => (value === undefined ? '' : String(value).replace('.', ','));
  return { width: text(listed?.width), depth: text(listed?.depth), height: text(listed?.height) };
};

/** A size in metres as the listed size (cm, one decimal). */
const cmSize = (size: ProductCaptureSize): NonNullable<GuidedProduct['listed']> =>
  ({ width: Math.round(size.width * 1000) / 10, depth: Math.round(size.depth * 1000) / 10, height: Math.round(size.height * 1000) / 10 });

/** OC-15 P2 §2.3: the form's size differs from the product's listed one (compared in cm, as both show it). */
export function sizeChanged(listed: GuidedProduct['listed'], declared: ProductCaptureSize | null): boolean {
  if (!declared) return false;
  if (!listed) return true;
  const cmOf = (metres: number) => Math.round(metres * 1000) / 10;
  return cmOf(declared.width) !== listed.width || cmOf(declared.depth) !== listed.depth || cmOf(declared.height) !== listed.height;
}

/**
 * OC-15 P2 §2.3: `PATCH vendor/products/:id` with the size in metres (no entitlement is touched: only `activate` checks
 * quota). True when the server took it; the product list is read again then.
 */
/** The product update's size fields (`PATCH vendor/products/:id`, `UpdateProductDto` width/depth/height, metres). */
type ProductSizeBody = { width: number; depth: number; height: number };
/**
 * The generated `UpdateProductDto` marks `fixtureType` and `isBundle` required, but the route is a partial update (only
 * the fields sent change; vendor-products.controller.ts:210), so the typed client is given the size alone through this.
 */
const sizeUpdate = <T,>(body: ProductSizeBody): NonNullable<T> => body as unknown as NonNullable<T>;
export async function saveProductSize(productId: string, size: ProductCaptureSize): Promise<boolean> {
  try {
    await unwrap(client.PATCH('/api/v1/vendor/products/{id}', { params: { path: { id: productId } },
      body: sizeUpdate({ width: size.width, depth: size.depth, height: size.height }) }));
  } catch { return false; }
  void queryClient.invalidateQueries({ queryKey: ['object-capture-products'] }).catch(() => undefined);
  return true;
}

/** What a manifest (or draft) frame says for certain of its view (views.ts `viewOfFrame`), its camera placed about the box. */
function certainView(frame: ProductCaptureManifest['frames'][number] | undefined, box: ProductCaptureManifest['box'], still: { role?: string; target: string; face?: string }): ViewSlot | null {
  const azimuth = frame && box && frame.transform.length === 16 ? poseFromPosition(frame.transform.slice(12, 15), box)?.azimuth ?? null : null;
  return viewOfFrame({ role: still.role, target: still.target, face: frame?.face ?? still.face, faceConfidence: frame?.faceConfidence,
    turnUnresolved: frame?.turnUnresolved, azimuth, turned: typeof frame?.turnEpoch === 'number' || typeof frame?.productYaw === 'number' });
}

/**
 * OC-15 P2 §5.1, OC-40: the native stills as the grid's stills, each with the view the capture kept for it. A still nobody
 * kept a view for (an older build's capture, or one the app was closed in) has only what its manifest frame says for
 * certain (`viewOfFrame`); the camera's place about the box counts there only when the product was not turned.
 */
export function reviewStills(stills: readonly ProductCaptureStill[], manifest: ProductCaptureManifest | null, views: CaptureViews = new Map()): PhotoStill[] {
  return stills.map((still) => {
    const frame = manifest?.frames.find((item) => item.index === still.index);
    const kept = views.get(still.index);
    const view = kept !== undefined ? kept : certainView(frame, manifest?.box ?? null, still);
    return { index: still.index, uri: still.uri, target: still.target, sharpness: still.sharpness, turns: still.turns, view };
  });
}

/** The grid's choices after its stills were read again (an append): a still already shown keeps the vendor's choice. */
export function mergedChoices(previous: readonly PhotoChoice[] | null, next: readonly PhotoChoice[]): PhotoChoice[] {
  if (!previous) return [...next];
  const kept = new Map(previous.map((choice) => [choice.index, choice]));
  // A new still keeps its hint only while the selection stays within 12; past that it starts as "Kullanma".
  let selected = next.filter((choice) => kept.get(choice.index)?.slot).length;
  return next.map((choice) => {
    const old = kept.get(choice.index);
    if (old) return old;
    if (!choice.slot) return choice;
    if (selected >= PHOTO_UPLOAD_MAX) return { index: choice.index, slot: null };
    selected += 1;
    return choice;
  });
}

/** OC-15 P2 §2.4: a finished capture of this owner with its binding (the "pending upload" row), or none (pre-P2: "Sil" only). */
type FinishedRow = { entry: ProductCaptureEntry; binding: CaptureProductBinding | null };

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
        ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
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

type Running = { start: GuidedStart; hints: Record<string, string> };
/** OC-15 P2 §2.4: the product a run's capture is bound to. */
type BoundProduct = { productId: string; productName: string };

/** A resumed or appended draft's start: its template (confirmed or not), its form answers and its stored stills with the views kept for them (OC-40). */
export function draftRunning(draft: ProductCaptureDraft, views: CaptureViews = new Map(), aiCalls = 0): Running {
  // OC-40: the view kept on the phone; without one (an older build's draft) what its frame says for certain, or nothing.
  const viewOf = (f: ProductCaptureDraft['frames'][number]): { view?: ViewSlot | null } => {
    if (views.has(f.index)) return { view: views.get(f.index)! };
    const view = certainView(f, draft.box, f);
    return view ? { view } : {};
  };
  return {
    start: { templateId: draft.templateId, templateConfirmed: draft.templateConfirmed, againstWall: draft.againstWall, bottomVisible: draft.bottomVisible,
      sizeConfirmed: draft.sizeConfirmed, aiCalls,
      // OC-14 template optional: a draft going on without a template resumes so (no name call, no template's parts).
      ...(draft.templateNone ? { templateNone: true } : {}),
      // Flow v3 review (finding 7): the start choice the draft kept.
      ...(draft.captureMode ? { captureMode: draft.captureMode } : {}),
      // §21.2/§21.3: a stored still keeps its label, its turn-mode yaw and (flow v3 review) its turn epoch.
      stills: draft.frames.map((f) => ({ index: f.index, role: f.role, sharpness: f.sharpness, mask: f.mask !== null, transform: f.transform,
        face: f.face ?? null, faceConfidence: f.faceConfidence ?? null, productYaw: f.productYaw ?? null, turnEpoch: f.turnEpoch ?? null,
        ...viewOf(f) })),
    },
    hints: draft.materialHints,
  };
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
  // OC-28 §11: or the library-only path on an iPhone without LiDAR.
  if (!photoEntryShown(vendor.data?.status)) return <Redirect href="/" />;
  return <GuidedCaptureFlow />;
}

function GuidedCaptureFlow() {
  const { t } = useTranslation();
  // OC-15 P2 §2: the product the next capture is for (none: the test build without one).
  const [product, setProduct] = useState<GuidedProduct | null>(null);
  // OC-15 P2 §3.1: stills that go to the photo model need the PRODUCT_PHOTOS grant (version 2 or later): every vendor-build
  // capture, and a test-build capture once a product is chosen.
  const consent = useObjectCaptureConsent({ purpose: guidedCaptureBuild() === 'vendor' || product ? 'productPhotos' : 'scanFrames' });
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
  /** Review M1: the consent card's line after a refused grant (`answerConsent`). */
  const [consentError, setConsentError] = useState<string | null>(null);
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
  // The last launch, for "Tekrar dene" after a failure (§19), with the product it was for (OC-15 P2).
  const lastRun = useRef<{ running: Running; launch: (options: GuidedStartOptions) => Promise<GuidedCaptureResult>; product: BoundProduct | null } | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [submitLine, setSubmitLine] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // OC-15 P2 §8.2: the test build or the vendor build (the vendor entry waits for its sentences, VendorOverview).
  const build = guidedCaptureBuild();
  // OC-15 P2 §2: the product step (the route's optional `productId`, as ScanScreen), its preflight and size, the binding.
  const vendor = useVendorMe();
  // OC-28 §11: the camera capture needs a LiDAR iPhone with the bridge; without it the screen is the library-only path
  // (product, size, hint, "Galeriden ekle", the grid, the rows), where the library path is open.
  const cameraCapture = build !== null && isProductDepthCaptureSupported() && guidedCaptureAvailable();
  const libraryOnlyScreen = !cameraCapture && libraryEntryShown(vendor.data?.status);
  const enabled = cameraCapture || libraryOnlyScreen;
  const { productId: productParam } = useLocalSearchParams<{ productId?: string | string[] }>();
  const requestedParam = Array.isArray(productParam) ? productParam[0] : productParam;
  const requestedProduct = requestedParam && isScanId(requestedParam) ? requestedParam.toLowerCase() : undefined;
  const products = useScanProducts(vendor.data?.id ?? '', !!vendor.data?.id && enabled && consent.state === 'granted');
  // The loaded products' names, for a binding made from a list row (`refresh`, `resume`).
  const productNames = useRef(new Map<string, string>());
  useEffect(() => { for (const item of scannableProducts(products)) productNames.current.set(item.id, item.name); }, [products]);
  // The route's product is picked once: after a pick ("Başka ürün" remounts the step) the picker stays.
  const [requestUsed, setRequestUsed] = useState(false);
  const [starting, setStarting] = useState(false);
  const startInFlight = useRef(false);
  /**
   * The replace warning, for the camera's start or (OC-28 §8.1) the library-only start; `camera` is that start from
   * "Fotoğraf çek" (§13), so "Devam et" opens the camera again, not the picker.
   */
  const [replaceWarn, setReplaceWarn] = useState<false | 'capture' | 'library' | 'camera'>(false);
  /** The product of the next `run` (a new capture, a resume, an append); `run` takes it at its start. */
  const runProduct = useRef<BoundProduct | null>(null);
  // OC-15 P2 §5, §6: the review grid, the upload and start, the run and its poll; one line for every step and refusal.
  const [photoLine, setPhotoLine] = useState<string | null>(null);
  /** OC-28: `assetIds` are the library photos' asset ids already shown (a second pick of one adds no tile). */
  /** OC-28 §8: `library` for a library-only grid: the product's set as read at its opening, and whether the upload appends. */
  const [review, setReview] = useState<{ captureId: string; product: BoundProduct; stills: PhotoStill[]; choices: PhotoChoice[]; assetIds?: string[];
    /** OC-28 §8.3: the library tiles a photo-set 201 took (they are in the set: an append of them would be a duplicate). */
    sent?: number[];
    library?: { set: LibrarySetMode; append: boolean } } | null>(null);
  const reviewRef = useRef(review);
  useEffect(() => { reviewRef.current = review; }, [review]);
  const [uploading, setUploading] = useState(false);
  const uploadInFlight = useRef(false);
  /** OC-28: a library pick and its encoding (one at a time; "Yükle" waits for it). */
  const [picking, setPicking] = useState(false);
  const libraryInFlight = useRef(false);
  /** OC-28 §9: "Yükle" would replace a set no run uses: the question first (as the web's `slots.replaceWarn`). */
  const [replaceAsk, setReplaceAsk] = useState(false);
  /**
   * OC-28 §8.2: library-only sessions. `libraryIds` are their ids (made here, or read from `source: 'library'` bindings);
   * `libraryTiles` keeps each one's picked tiles for the session, so a grid opened again (reupload, a retry) has them;
   * `libraryHints` the form's material hint at the entry. `libraryRows` are the stored library bindings (the rows).
   */
  const libraryIds = useRef(new Set<string>());
  const libraryTiles = useRef(new Map<string, { productId: string; stills: PhotoStill[]; choices: PhotoChoice[]; assetIds?: string[]; sent?: number[] }>());
  const libraryHints = useRef(new Map<string, string>());
  const [libraryRows, setLibraryRows] = useState<{ captureId: string; binding: CaptureProductBinding }[]>([]);
  const libraryRowsRef = useRef(libraryRows);
  useEffect(() => { libraryRowsRef.current = libraryRows; }, [libraryRows]);
  useEffect(() => {
    if (review?.library) libraryTiles.current.set(review.captureId, { productId: review.product.productId, stills: review.stills, choices: review.choices,
      ...(review.assetIds ? { assetIds: review.assetIds } : {}), ...(review.sent ? { sent: review.sent } : {}) });
  }, [review]);
  /** The product whose run the result section reads, and the capture it is for (null when not known: OC-16b §4.4). */
  const [modelFor, setModelFor] = useState<{ productId: string; captureId: string | null; poll: number } | null>(null);
  const [modelRun, setModelRun] = useState<PhotoModelRun | null>(null);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  /** A start to try again (after retryAt, or once the size is fixed) with the engine it asked for (OC-17 B3; none: no body). */
  const [retryStart, setRetryStart] = useState<{ productId: string; captureId: string; engine?: PhotoModelEngine } | null>(null);
  const [sizeFix, setSizeFix] = useState<{ productId: string; captureId: string; engine?: PhotoModelEngine } | null>(null);
  /**
   * OC-17 B3 (spec §9): the engines each product offers, from this screen's own reads of its run (the preflight, the pending
   * row, the failed rows, the poll, the start), and the vendor's choice per product (default: the first offered). The grid
   * shows the chips only when its product offers more than one; a product not read yet gets none (its start has no body).
   */
  const [engineOffers, setEngineOffers] = useState<Record<string, PhotoModelEngine[]>>({});
  const [engineChoice, setEngineChoice] = useState<Record<string, PhotoModelEngine>>({});
  /** The latest offers for `noteEngines` (stable, called from the poll and the reads): a poll that reads the same list sets nothing. */
  const engineOffersRef = useRef(engineOffers);
  /** OC-36: the vendor's balance and the prices, from the same reads (the balance is the vendor's, not the product's). */
  const [credits, setCredits] = useState<PhotoModelCredits | null>(null);
  const noteEngines = useCallback((productId: string, state: PhotoModelState) => {
    const next = state.credits ?? null;
    setCredits((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    const known = engineOffersRef.current[productId];
    if (known && known.join() === state.engines.join()) return;
    engineOffersRef.current = { ...engineOffersRef.current, [productId]: state.engines };
    setEngineOffers(engineOffersRef.current);
  }, []);
  const chooseEngine = (productId: string, engine: PhotoModelEngine) => setEngineChoice((current) => ({ ...current, [productId]: engine }));
  /** The grid's chips for a product: the offered engines and the selected one, or null when there is no choice to show. */
  const engineChipsFor = (productId: string): { engines: PhotoModelEngine[]; chosen: PhotoModelEngine } | null => {
    const engines = engineOffers[productId];
    if (!DETAILED_ENGINE_SENTENCES_RELEASED || !engines || !offersEngineChoice(engines)) return null;
    const picked = engineChoice[productId];
    return { engines, chosen: picked && engines.includes(picked) ? picked : engines[0]! };
  };
  /** OC-36: the price of a start of this product that asks for `preferred`; null while not known (nothing is shown or stopped). */
  const priceFor = (productId: string, preferred?: PhotoModelEngine): StartPrice | null =>
    (VENDOR_CREDIT_SENTENCES_RELEASED ? startPriceOf(credits, engineOffers[productId], preferred) : null);
  const [consentProblem, setConsentProblem] = useState(false);
  const [finished, setFinished] = useState<FinishedRow[]>([]);
  const [pendingBusy, setPendingBusy] = useState(false);
  const pendingInFlight = useRef(false);
  const startModelInFlight = useRef(false);
  /** After a failed list or prepare: what "Tekrar dene" does again (open the grid, or the upload). */
  const [prepareRetry, setPrepareRetry] = useState<{ kind: 'open'; captureId: string; bound: BoundProduct } | { kind: 'upload' } | null>(null);
  const [startingModel, setStartingModel] = useState(false);
  /** Bindings this screen already tried to write from a list row or to name: a failed write is not retried in a loop. */
  const bindTried = useRef(new Set<string>());
  /** One photo action at a time: a pending row, "Çekime başla", an upload or a start never overlap. */
  const photoBusy = () => pendingInFlight.current || startInFlight.current || runInFlight.current || uploadInFlight.current || startModelInFlight.current
    || libraryInFlight.current;
  /** OC-16b §4.2: started captures whose run FAILED and is theirs, with the run (for its lines); replaced by each read. */
  const [failed, setFailed] = useState<Record<string, { action: FailedAction; run: PhotoModelRun }>>({});
  /**
   * OC-36: the open runs the server knows (being made, or a model to look at), by product: a run goes on without the app, so
   * a vendor who left the screen or closed the app finds it here. Its poll shows the product of `modelFor`, not this list.
   */
  const [openRuns, setOpenRuns] = useState<Record<string, OpenRun>>({});
  const openRunsRef = useRef(openRuns);
  /** Bumped when a photo action begins (a retry, a start, an upload, a pending row): reads begun before it are dropped. */
  const failedGen = useRef(0);
  /** The latest `readFailedRuns` call: an older one answering later is dropped. */
  const failedSeq = useRef(0);
  /** Bumped to read the failed runs again (a retry ended, the poll stopped on FAILED). */
  const [failedReads, setFailedReads] = useState(0);

  const refresh = useCallback(async () => {
    if (!ownerKey) return;
    const rows = await listProductDepthCaptures(ownerKey).catch(() => []);
    if (!mounted.current) return;
    setDrafts(rows.filter((row) => row.status === 'draft' && !appended.current.has(row.captureId)));
    // OC-15 P2 §2.4, §14.2: a finished capture started for a product but killed before its binding was written (the native
    // header keeps the product) is bound now, from the list row (its name when the product list knows it).
    const bindings = await listCaptureProducts(ownerKey);
    for (const row of rows) {
      if (row.status !== 'finished' || bindings[row.captureId] || !row.productId || bindTried.current.has(row.captureId)) continue;
      bindTried.current.add(row.captureId);
      const made = Date.parse(row.createdAt);
      const bound = { productId: row.productId, productName: productNames.current.get(row.productId) ?? '' };
      await setCaptureProduct(ownerKey, row.captureId, bound, Number.isFinite(made) ? new Date(made) : new Date()).catch(() => undefined);
    }
    const all = await listCaptureProducts(ownerKey);
    // OC-28 §8.2: library-only bindings have no native row; they are listed from the store.
    const library = Object.entries(all).flatMap(([captureId, binding]) => (binding.source === 'library' ? [{ captureId, binding }] : []));
    for (const row of library) libraryIds.current.add(row.captureId);
    if (mounted.current) {
      setFinished(rows.filter((row) => row.status === 'finished').map((entry) => ({ entry, binding: all[entry.captureId] ?? null })));
      setLibraryRows(library);
    }
  }, [ownerKey]);
  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);
  // A binding made before the product list was read (a killed capture's row, a killed draft's resume) has no name: it gets
  // the product's name once the list knows it.
  useEffect(() => {
    if (!ownerKey) return;
    const names = new Map(scannableProducts(products).map((item) => [item.id, item.name]));
    const unnamed = finished.flatMap((row) => (row.binding && !row.binding.productName && names.has(row.binding.productId)
      && !bindTried.current.has(`name:${row.entry.captureId}`)
      ? [{ captureId: row.entry.captureId, productId: row.binding.productId, productName: names.get(row.binding.productId)! }] : []));
    if (unnamed.length === 0) return;
    for (const row of unnamed) bindTried.current.add(`name:${row.captureId}`);
    // Once per capture; the list is read again only when a write went through (a failing storage never loops).
    void Promise.all(unnamed.map((row) => setCaptureProduct(ownerKey, row.captureId, row).then(() => true, () => false)))
      .then((written) => { if (written.some(Boolean)) void refresh(); });
  }, [ownerKey, products, finished, refresh]);

  // OC-15 P2 §6.3: the run is read while the screen is focused (at once, then every 2.5 s while it works); leaving the screen
  // stops it, and coming back (from the panel page) reads it again.
  useFocusEffect(useCallback(() => {
    if (!modelFor) return undefined;
    setPollTimedOut(false);
    const poll = pollPhotoModel(modelFor.productId, (state) => { if (mounted.current) { setModelRun(state.run); noteEngines(modelFor.productId, state); } });
    void poll.done.then((end) => {
      if (!mounted.current || end.kind === 'cancelled') return;
      // OC-16b §4.2: a run that ended FAILED: the failed rows are read again.
      if (end.kind === 'stopped') { if (end.state.run?.status === 'FAILED') setFailedReads((n) => n + 1); return; }
      if (end.kind === 'timeout') setPollTimedOut(true);
      else if (end.kind === 'closed') setPhotoLine(t('objectCapture.photoModel.closed'));
      else setPhotoLine(t('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'));
    });
    return () => poll.cancel();
  }, [modelFor, t, noteEngines]));

  /**
   * OC-16b §4.2: the run of each product with a started capture (the newest upload per product, at most 5 products), read in
   * parallel; a FAILED run that is the capture's gives it the failed row. A failed read gives no row. Applied only when no
   * photo action began meanwhile (`failedGen`). OC-36: the same reads give the open runs (`openRuns`), with the product on
   * the form (its run may have been started on the web or before a reinstall); there a failed read keeps what was known.
   */
  const readFailedRuns = useCallback(async (rows: readonly { captureId: string; binding: CaptureProductBinding | null }[], onForm: { id: string; name: string } | null) => {
    const gen = failedGen.current;
    // Two reads of the same generation may answer out of order: only the latest one is applied.
    const seq = ++failedSeq.current;
    const at = (value: string | null) => { const parsed = value ? Date.parse(value) : NaN; return Number.isFinite(parsed) ? parsed : 0; };
    const newest = new Map<string, { captureId: string; binding: CaptureProductBinding }>();
    for (const row of rows) {
      const binding = row.binding;
      // OC-36: an uploaded set too: its start may have gone through although the app closed before the mark was written.
      if (!isUploadedCaptureProduct(binding)) continue;
      const have = newest.get(binding.productId);
      if (!have || at(binding.setUploadedAt) > at(have.binding.setUploadedAt)) newest.set(binding.productId, { captureId: row.captureId, binding });
    }
    const picked = [...newest.values()].sort((a, b) => at(b.binding.setUploadedAt) - at(a.binding.setUploadedAt)).slice(0, 5);
    const extra = onForm && !picked.some((item) => item.binding.productId === onForm.id) ? onForm : null;
    const [reads, extraRead] = await Promise.all([
      Promise.all(picked.map((item) => getPhotoModelRun(item.binding.productId).catch(() => null))),
      extra ? getPhotoModelRun(extra.id).catch(() => null) : null,
    ]);
    if (!mounted.current || failedGen.current !== gen || failedSeq.current !== seq) return;
    const next: Record<string, { action: FailedAction; run: PhotoModelRun }> = {};
    const open: Record<string, OpenRun> = {};
    const noteOpen = (productId: string, name: string, captureId: string | null, read: Awaited<ReturnType<typeof getPhotoModelRun>> | null) => {
      const before = openRunsRef.current[productId];
      // Only a failure the next read may not have keeps what was known (else a deleted product would be read for ever).
      if (read?.kind !== 'ok') { if (before && (!read || (read.kind === 'failed' && transientRead(read.status)))) open[productId] = before; return; }
      const { run } = read.value;
      // A run seen here that ended without its own row (failed, or new photos that wait for a start) still says how it ended.
      const hasRow = (captureId && next[captureId]) || rows.some((row) => row.binding?.productId === productId && isPendingCaptureProduct(row.binding));
      if (run && (isOpenRun(run) || (before?.run.id === run.id && !hasRow))) open[productId] = { name, captureId, run };
    };
    picked.forEach((item, index) => {
      const read = reads[index];
      if (read?.kind === 'ok') noteEngines(item.binding.productId, read.value);
      if (read?.kind === 'ok' && read.value.run) {
        const action = failedRunAction(item.binding, read.value);
        if (action) next[item.captureId] = { action, run: read.value.run };
      }
      noteOpen(item.binding.productId, item.binding.productName || (productNames.current.get(item.binding.productId) ?? ''), item.captureId, read ?? null);
    });
    if (extra) {
      if (extraRead?.kind === 'ok') noteEngines(extra.id, extraRead.value);
      noteOpen(extra.id, extra.name, null, extraRead);
    }
    // The start's mark was lost: this set's run is under way, so the capture is a started one.
    const lost = picked.flatMap((item) => {
      const run = open[item.binding.productId]?.run;
      return run && isOpenRun(run) && isPendingCaptureProduct(item.binding) && runIsOurs(item.binding, run) ? [{ captureId: item.captureId, runId: run.id }] : [];
    });
    if (ownerKey && lost.length > 0) void Promise.all(lost.map((item) => markCaptureStarted(ownerKey, item.captureId, item.runId))).then(() => refresh(), () => undefined);
    setFailed(next);
    openRunsRef.current = open;
    setOpenRuns(open);
  }, [noteEngines, ownerKey, refresh]);
  const formProductId = product?.id ?? null;
  const formProductName = product?.name ?? '';
  const finishedRef = useRef(finished);
  useEffect(() => { finishedRef.current = finished; }, [finished]);
  const startedKey = [...finished.map((row) => ({ captureId: row.entry.captureId, binding: row.binding })), ...libraryRows].flatMap((row) => (isUploadedCaptureProduct(row.binding)
    ? [`${row.captureId}:${row.binding.productId}:${row.binding.setUploadedAt}:${row.binding.startedAt}:${row.binding.runId}`] : [])).join('|');
  // On focus (also the return from the panel page), when a started binding changes, and on a `failedReads` bump; only while
  // the photos' consent holds.
  useFocusEffect(useCallback(() => {
    if (!ownerKey || consent.state !== 'granted') return undefined;
    void readFailedRuns([...finishedRef.current.map((row) => ({ captureId: row.entry.captureId, binding: row.binding })), ...libraryRowsRef.current],
      formProductId ? { id: formProductId, name: formProductName } : null);
    return undefined;
    // `startedKey` and `failedReads` are the re-read triggers named above, not values the callback reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerKey, consent.state, startedKey, failedReads, formProductId, formProductName, readFailedRuns]));
  // OC-36: while a listed run is being made it is read again now and then, only on the focused screen.
  const openRunWorks = Object.entries(openRuns).some(([productId, item]) => productId !== modelFor?.productId && isPollingStatus({ run: item.run }));
  useFocusEffect(useCallback(() => {
    if (!openRunWorks) return undefined;
    const timer = setInterval(() => setFailedReads((n) => n + 1), OPEN_RUN_READ_MS);
    return () => clearInterval(timer);
  }, [openRunWorks]));
  // OC-36: back from the background (timers slept, the poll's time may be over): everything shown is read again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      setFailedReads((n) => n + 1);
      setModelFor((current) => (current ? { ...current, poll: current.poll + 1 } : current));
    });
    return () => sub.remove();
  }, []);

  // OC-28 §11: without the camera capture the library-only gate needs the vendor's status; a cold deep link waits for it.
  if (!enabled && !vendor.data && vendor.isLoading) return <Screen><Spinner /></Screen>;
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
    } catch (failure) {
      // OC-15 P2 §7: a 404 (the skeleton route not served here) shows no card and no line.
      if (failure instanceof SkeletonRequestError && failure.status === 404) { if (current()) { setSkeleton(null); setMeasured(null); } return; }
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
    // OC-15 P2 §2.4: this run's product (none: the test build without a product, or a pre-P2 draft).
    const bound = runProduct.current;
    runProduct.current = null;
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
    lastRun.current = appendOf ? null : { running, launch, product: bound };
    setBusy(true); setError(null); setCanRetry(false); setResult(null); setSkeleton(null); setSkeletonError(null); setMeasured(null); setModel(null); setPreviewOpen(false);
    setConfirming(null);
    measurement.current += 1;
    // Pending AI answers can still decide labels after native capture ends. Only the active run can write to the host.
    let nativeActive = true;
    // OC-40: the views (and the vendor's answers) are kept after every photo and answer, one write after the other: iOS may
    // close the app at any time. The capture's id comes with the host's signals.
    let liveId = knownId ?? appendOf ?? null;
    let kept: Promise<void> = Promise.resolve();
    const keepViews = (views: ReadonlyMap<number, ViewSlot | null>, aiCalls: number) => {
      const id = liveId;
      if (ownerKey && id) kept = kept.then(() => saveCaptureViews(ownerKey, id, views, aiCalls));
      return kept;
    };
    const controller = new GuidedController(guidedStartFor(build, running.start), {
      t: (key, options) => t(key, options), hints: running.hints, now: () => Date.now(),
      // An AI answer after the run ended is the screen's to keep (below): the capture may be gone, or running again.
      keep: (views, aiCalls) => { if (nativeActive) void keepViews(views, aiCalls); },
      setLine: (line, progress, notShotEnabled, choices, dial, spoken) => {
        if (nativeActive) void setGuidedLine(line, progress, notShotEnabled, choices, dial ?? null, spoken).catch(() => undefined);
      },
      capture: async (request) => { if (nativeActive) return captureGuidedStill(request); return null; },
      log: (fields) => appendGuidedDiagnostics(fields),
      record: (event, fields) => recorder.event(event, fields),
      setTemplate: async (id) => nativeActive && setGuidedTemplate(id),
      setNoTemplate: async () => nativeActive && setGuidedNoTemplate(),
      setTurnMode: async (mode) => nativeActive && setGuidedTurnMode(mode),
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
      // The host puts the capture's id in its signals: the buffered events go at once (else at the start's end).
      if (typeof raw?.captureId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw.captureId)) { liveId = raw.captureId; recorder.setCaptureId(raw.captureId); }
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
      // OC-15 P2 §2.4: the binding is written when the start (or the resume) resolves; a failed write leaves the native
      // header's product, which `refresh` binds from.
      if (outcome.status !== 'cancelled' && bound && ownerKey) await setCaptureProduct(ownerKey, outcome.captureId, bound).catch(() => undefined);
      // OC-40: the views the capture decided, for the grid and a resume (again below, once late AI answers are in). A cancelled
      // run leaves what was kept before it: its own photos are gone.
      if (outcome.status !== 'cancelled') { liveId = outcome.captureId; await keepViews(controller.views, controller.aiCalls); }
      else if (ownerKey && liveId) {
        const before = new Map((running.start.stills ?? []).flatMap((still) => (still.view !== undefined ? [[still.index, still.view] as const] : [])));
        if (before.size > 0) await keepViews(before, controller.aiCalls);
        else { await kept; await removeCaptureViews(ownerKey, liveId); }
        liveId = null;
      }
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
        await keepViews(controller.views, controller.aiCalls);
        const previous = decidedLabels.current?.captureId === outcome.captureId ? decidedLabels.current.labels : new Map<number, ProductCaptureFrameLabel>();
        for (const label of controller.frameLabels) previous.set(label.index, label);
        decidedLabels.current = { captureId: outcome.captureId, labels: previous };
        // OC-15 P2 §5, §7: a bound capture opens the review grid first; the test build's measure comes after it and never
        // holds it (its sheet, failure or 404 only touch the card).
        if (bound && mounted.current) await openReview(outcome.captureId, bound);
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
  // OC-15 P2 §2.3: the vendor build needs a product and its size; the test build goes on as before without one.
  const formReady = !!form && (build !== 'vendor' || (!!product && form.declared !== null));
  const line = (key: string, options?: Record<string, unknown>) => { if (mounted.current) setPhotoLine(t(key, options)); };
  const closePhotoFlow = () => {
    setReplaceAsk(false);
    setReview(null); setModelFor(null); setModelRun(null); setPollTimedOut(false); setRetryStart(null); setSizeFix(null); setConsentProblem(false); setPhotoLine(null);
    setPrepareRetry(null);
  };
  const pickProduct = (picked: ScanProduct) => {
    const next = guidedProductOf(picked);
    setProduct(next); setReplaceWarn(false); setPhotoLine(null); setRequestUsed(true);
    setInput((current) => ({ ...current, ...sizeInputOf(next.listed) }));
  };

  /**
   * OC-15 P2 §2.5 with §14 item 5: before the camera. The text not released (`grantable`) or the gate closed (403/503):
   * the closed line; a model in review: its line; either stops. A live run asks the replace warning first. A failed read
   * says the service cannot be reached and starts nothing.
   */
  const preflight = async (productId: string): Promise<'go' | 'warn' | 'stop'> => {
    if (consent.grantable === false) { line('objectCapture.photoModel.closed'); return 'stop'; }
    const read = await getPhotoModelRun(productId);
    if (read.kind === 'closed') { line('objectCapture.photoModel.closed'); return 'stop'; }
    if (read.kind === 'failed') { line('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'); return 'stop'; }
    noteEngines(productId, read.value);
    if (read.value.run?.inReview) { line('objectCapture.photoModel.run.inReview'); return 'stop'; }
    // OC-36: with too few credits the shoot and the upload go on, except where they would end a run that no new one could replace.
    if (VENDOR_CREDIT_SENTENCES_RELEASED && read.value.run?.canCancel && cannotStartAny(read.value)) { line('objectCapture.photoModel.credits.low'); return 'stop'; }
    return read.value.run?.canCancel ? 'warn' : 'go';
  };

  /** "Çekime başla": for a product, the preflight (unless the replace warning was just answered) and the size, then the camera. */
  const start = async (replaceAccepted = false) => {
    if (!ownerKey || !form || !formReady || photoBusy()) return;
    const chosen = product;
    startInFlight.current = true; setStarting(true); setReplaceWarn(false);
    try {
      if (chosen) {
        closePhotoFlow();
        // OC-17 B3: a new capture opens its grid on the default engine again (the choice held only for the last one).
        setEngineChoice((current) => { if (!(chosen.id in current)) return current; const next = { ...current }; delete next[chosen.id]; return next; });
        if (!replaceAccepted) {
          const answer = await preflight(chosen.id);
          if (answer === 'stop') return;
          if (answer === 'warn') { if (mounted.current) setReplaceWarn('capture'); return; }
        }
        if (form.declared && sizeChanged(chosen.listed, form.declared)) {
          if (!(await saveProductSize(chosen.id, form.declared))) { line('objectCapture.errors.sizeSave'); return; }
          if (mounted.current) setProduct({ ...chosen, listed: cmSize(form.declared) });
        }
      }
      if (!mounted.current) return;
      const next = guidedNewStart(build, form);
      const nativeForm = chosen ? { ...next.form, productId: chosen.id } : next.form;
      runProduct.current = chosen ? { productId: chosen.id, productName: chosen.name } : null;
      void run({ start: next.start, hints: form.materialHints }, (options) => startGuidedCapture(ownerKey, nativeForm, options));
    } finally {
      startInFlight.current = false;
      if (mounted.current) setStarting(false);
    }
  };

  /** OC-15 P2 §5: the grid for a finished, bound capture: its stills (faces and hints from the labelled manifest when it reads). */
  const openReview = async (captureId: string, bound: BoundProduct) => {
    if (!ownerKey) return;
    // OC-28 §8.2: a library-only session has no stills: its grid is its kept tiles over the product's set.
    if (libraryIds.current.has(captureId)) { await openLibraryReview(captureId, bound); return; }
    const source = productCaptureStillSource();
    setPrepareRetry(null);
    if (!source) { line('objectCapture.review.prepareFailed', { code: 'UNSUPPORTED' }); return; }
    try {
      // OC-17 B3: a grid reached without a read of this product's run (a draft resumed after the app was closed) reads it
      // once for the engines; a failed read shows no chips (the start then has no body).
      if (!engineOffersRef.current[bound.productId]) {
        void getPhotoModelRun(bound.productId).then((read) => { if (read.kind === 'ok' && mounted.current) noteEngines(bound.productId, read.value); }, () => undefined);
      }
      const stills = await source.list(ownerKey, captureId);
      const manifest = await readProductDepthManifest(ownerKey, captureId).catch(() => null);
      const labelled = manifest ? manifestWithLabels(manifest, labelsFor(captureId)) : null;
      const shown = reviewStills(stills, labelled, await readCaptureViews(ownerKey, captureId));
      if (!mounted.current) return;
      const same = reviewRef.current?.captureId === captureId ? reviewRef.current : null;
      const previous = same ? same.choices : null;
      // OC-28: the library tiles are not in the native list; they stay (with the vendor's views) when the grid is read again.
      const library = (same?.stills ?? []).filter((still) => isLibraryIndex(still.index));
      const libraryChoices = library.map((still) => ({ index: still.index, slot: null }));
      setReview({ captureId, product: bound, stills: [...shown, ...library],
        choices: mergedChoices(previous, [...initialPhotoChoices(shown, sharpnessFloor(shown.map((still) => still.sharpness))), ...libraryChoices]), ...(same?.assetIds ? { assetIds: same.assetIds } : {}) });
    } catch (failure) {
      line('objectCapture.review.prepareFailed', { code: guidedErrorCode(failure, 'UNKNOWN') });
      if (mounted.current) setPrepareRetry({ kind: 'open', captureId, bound });
    }
  };

  const chooseSlot = (index: number, slot: CapturePhotoSlot | null) => {
    setReview((current) => (current ? { ...current, choices: choosePhotoSlot(current.choices, index, slot) } : current));
  };

  /** Reads the run while focused (the result section), from this state. */
  const showRun = (productId: string, captureId: string | null, value: PhotoModelRun | null) => {
    setReview(null); setPhotoLine(null); setModelRun(value);
    setModelFor((current) => ({ productId, captureId, poll: (current?.poll ?? 0) + 1 }));
  };
  /** The product of a capture's binding as the size fields need it (the loaded list's size when it knows the product). */
  const productForFix = (productId: string, name: string): GuidedProduct => {
    const loaded = scannableProducts(products).find((item) => item.id === productId);
    return loaded ? guidedProductOf(loaded) : { id: productId, name, listed: null };
  };

  /**
   * One line for each start answer (§6.2, §14 item 5); `started` marks the binding (whatever happens to the screen after)
   * and reads the run while focused. One start at a time. RUN_EXISTS for a run that is this capture's (made at or after
   * our upload, or we started it) is our own start: the run is read, not refused. OC-17 B3: `engine` is sent as `{engine}`;
   * without it the start has no body (the server's default), as before.
   */
  const startModel = async (productId: string, captureId: string, engine?: PhotoModelEngine) => {
    if (!ownerKey || startModelInFlight.current) return;
    startModelInFlight.current = true; setStartingModel(true);
    failedGen.current += 1;
    setRetryStart(null); setSizeFix(null); setPrepareRetry(null);
    try {
      // OC-24: the capture's own material hint (from its manifest, so a start after a restart or from the pending row
      // sends it too); an unreadable manifest is no hint. Never logged: the hint is the vendor's own words.
      const hint = libraryIds.current.has(captureId) ? libraryHints.current.get(captureId) ?? (await getCaptureProduct(ownerKey, captureId))?.hint ?? null : await captureHintOf(ownerKey, captureId);
      const answer: StartResult = hint ? await startPhotoModel(productId, engine, hint)
        : engine ? await startPhotoModel(productId, engine) : await startPhotoModel(productId);
      if (answer.kind === 'started') {
        noteEngines(productId, answer.state);
        await markCaptureStarted(ownerKey, captureId, answer.state.run?.id ?? null).catch(() => undefined);
        if (!mounted.current) return;
        showRun(productId, captureId, answer.state.run);
        void refresh();
        return;
      }
      if (answer.kind === 'generic' && answer.code === 'PHOTO_MODEL_RUN_EXISTS') {
        const [binding, read] = await Promise.all([getCaptureProduct(ownerKey, captureId), getPhotoModelRun(productId)]);
        const live = read.kind === 'ok' ? read.value.run : null;
        const since = binding?.setUploadedAt ? Date.parse(binding.setUploadedAt) : NaN;
        // OC-16b: a binding with the start's run id owns only that run (a run started on the web is not ours); without it,
        // as before (we started, or the run was made at or after our upload).
        const ours = !!live && PHOTO_MODEL_LIVE_STATUSES.includes(live.status)
          && (binding?.runId ? live.id === binding.runId
            : binding?.startedAt != null || (Number.isFinite(since) && Date.parse(live.createdAt ?? '') >= since));
        if (live && ours) {
          await markCaptureStarted(ownerKey, captureId, live.id).catch(() => undefined);
          if (!mounted.current) return;
          showRun(productId, captureId, live);
          void refresh();
          return;
        }
      }
      if (!mounted.current) return;
      switch (answer.kind) {
        case 'retryAt':
          setRetryStart({ productId, captureId, ...(engine ? { engine } : {}) });
          if (answer.retryAt) line('objectCapture.errors.retryAt', { time: new Date(answer.retryAt).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' }) });
          else line('objectCapture.photoModel.startFailed', { code: 'PHOTO_MODEL_PREVIOUS_RUN_ENDING' });
          return;
        case 'dayLimit': line('objectCapture.errors.dayLimit'); return;
        case 'productLimit': line('objectCapture.photoModel.run.reason.PRODUCT_LIMIT'); return;
        case 'inReview': line('objectCapture.photoModel.run.inReview'); return;
        case 'slotsMissing': {
          const missing = answer.missing.map((group) => group.map((slot) => t(`captureAdvice.slot.${slot}`)).join(' / ')).join(', ');
          line('objectCapture.photoModel.slots.reason.missing', { slots: missing });
          return;
        }
        // The server has no usable size: the form switches to this product's size fields; the same photos start again.
        case 'size': {
          const name = reviewRef.current?.captureId === captureId ? reviewRef.current.product.productName
            : finished.find((row) => row.entry.captureId === captureId)?.binding?.productName ?? '';
          const fixFor = productForFix(productId, name);
          setProduct(fixFor);
          setInput((current) => ({ ...current, ...sizeInputOf(fixFor.listed) }));
          setSizeFix({ productId, captureId, ...(engine ? { engine } : {}) });
          line('objectCapture.photoModel.run.reason.NOT_READY');
          return;
        }
        // No live set any more (expired or withdrawn): back to the grid to upload again.
        case 'reupload': {
          line('objectCapture.photoModel.setGone');
          const bound = reviewRef.current?.captureId === captureId ? reviewRef.current.product : finished.find((row) => row.entry.captureId === captureId)?.binding
            ?? libraryRowsRef.current.find((row) => row.captureId === captureId)?.binding;
          if (bound && reviewRef.current?.captureId !== captureId) await openReview(captureId, { productId: bound.productId, productName: bound.productName });
          return;
        }
        case 'closed': line('objectCapture.photoModel.closed'); return;
        case 'consent': await askConsentAgain(); return;
        case 'credits': {
          if (VENDOR_CREDIT_SENTENCES_RELEASED) line('objectCapture.photoModel.credits.low');
          else line('objectCapture.photoModel.startFailed', { code: 'VENDOR_SCAN_CREDITS_EXHAUSTED' });
          // The balance on the screen was old.
          const read = await getPhotoModelRun(productId);
          if (read.kind === 'ok' && mounted.current) noteEngines(productId, read.value);
          return;
        }
        case 'generic': case 'failed': {
          const own = `objectCapture.photoModel.startError.${answer.code}`;
          if (PHOTO_MODEL_LATER_SENTENCES_RELEASED && i18n.exists(own)) line(own); else line('objectCapture.photoModel.startFailed', { code: answer.code });
          // OC-17 B3: the engine is no longer offered (switched off meanwhile): the offers are read again, so the chips
          // show what the server offers now and "Yükle" does not ask for it again.
          if (answer.code === 'PHOTO_MODEL_ENGINE_UNAVAILABLE') {
            const read = await getPhotoModelRun(productId);
            if (read.kind === 'ok' && mounted.current) noteEngines(productId, read.value);
          }
          return;
        }
        default: return;
      }
    } finally {
      startModelInFlight.current = false;
      if (mounted.current) setStartingModel(false);
    }
  };
  /** "Tekrar dene" after retryAt: only when no other photo action runs. */
  const retryStartModel = (productId: string, captureId: string, engine?: PhotoModelEngine) => { if (!photoBusy()) void startModel(productId, captureId, engine); };

  /** A server consent refusal: the account is read again so the consent card comes back; R19 with "İzin ver" meanwhile. */
  const askConsentAgain = async () => {
    if (mounted.current) { setConsentProblem(true); setPhotoLine(null); }
    await queryClient.invalidateQueries({ queryKey: ['me'] }).catch(() => undefined);
  };

  /**
   * "Yükle" (§6.1, §14 items 1, 6): the upload copies of the selected stills (one at a time: a second tap does nothing), one
   * photo-set POST, the copies cleared whatever the answer, the set's mark, then the start. OC-28: a library photo is sent
   * as its encoded file (no copy); the stills' copies are prepared only when a still is selected, and the files and the
   * slots keep the grid's order (stills first, then the library photos).
   */
  const uploadReview = async (replaceConfirmed = false) => {
    const current = reviewRef.current;
    setReplaceAsk(false);
    const source = productCaptureStillSource();
    if (!ownerKey || !current || photoBusy() || !photoUploadState(current.choices, rulesFor(current)).canUpload) return;
    const { captureId, product: bound } = current;
    const photos = selectedPhotos(current.choices);
    const stills = photos.filter((photo) => !isLibraryIndex(photo.index));
    if (stills.length > 0 && !source) return;
    // OC-17 B3: the engine as the chips showed it at the tap (none when they were not shown: the start has no body).
    const engine = engineChipsFor(bound.productId)?.chosen;
    uploadInFlight.current = true; setUploading(true); setConsentProblem(false); setRetryStart(null); setPrepareRetry(null);
    failedGen.current += 1;
    const append = appendActive(current) && current.library?.set.kind === 'existing' ? current.library.set.stored : null;
    try {
      // OC-36: too few credits stop only the start, but photos that would end a live run are not sent when no new one can be
      // paid. Photos added to a run's own set end nothing: their round goes on by itself, and the start finds it.
      let startWaits = priceFor(bound.productId, engine)?.low === true;
      if (startWaits) {
        const read = await getPhotoModelRun(bound.productId);
        if (read.kind !== 'ok') { line(read.kind === 'closed' ? 'objectCapture.photoModel.closed' : 'objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'); return; }
        noteEngines(bound.productId, read.value);
        startWaits = startPriceOf(read.value.credits, read.value.engines, engine)?.low === true;
        if (startWaits && read.value.run?.canCancel) {
          if (append === null) { line('objectCapture.photoModel.credits.low'); return; }
          startWaits = false;
        }
      }
      // OC-28 §9: a replace of a set that no run uses asks first (a set a run uses was asked about at the start, with
      // `replaceWarnRun`). The library grid knows its set; a capture's grid reads the set and the run (a failed read asks nothing).
      if (!replaceConfirmed && append === null && replaceAskShown) {
        const ask = current.library
          ? current.library.set.kind === 'existing' && current.library.set.canAppend
          : await Promise.all([getPhotoSet(bound.productId), getPhotoModelRun(bound.productId)]).then(([setRead, runRead]) =>
            setRead.kind === 'ok' && !!setRead.value && runRead.kind === 'ok' && !runRead.value.run?.canCancel, () => false);
        if (ask) { if (mounted.current) setReplaceAsk(true); return; }
      }
      line('objectCapture.photoModel.slots.uploadingUnknown');
      let prepared: { uri: string }[] = [];
      if (stills.length > 0 && source) {
        try { prepared = await source.prepare(ownerKey, captureId, stills.map((photo) => photo.index)); }
        catch (failure) {
          line('objectCapture.review.prepareFailed', { code: guidedErrorCode(failure, 'UNKNOWN') });
          if (mounted.current) setPrepareRetry({ kind: 'upload' });
          return;
        }
      }
      const copies = new Map(stills.map((photo, position) => [photo.index, prepared[position]?.uri ?? '']));
      const library = new Map(current.stills.filter((still) => isLibraryIndex(still.index)).map((still) => [still.index, still.uri]));
      // A file without a URI is refused by `uploadPhotoSet` (INVALID_PHOTOS): nothing is sent with a slot out of place.
      const files = photos.map((photo) => ({ uri: (isLibraryIndex(photo.index) ? library.get(photo.index) : copies.get(photo.index)) ?? '', slot: photo.slot }));
      let sent;
      try {
        sent = append !== null ? await appendPhotoSet({ productId: bound.productId, captureId, userId: ownerKey, photos: files, stored: append })
          : await uploadPhotoSet({ productId: bound.productId, captureId, userId: ownerKey, photos: files });
      } finally {
        if (stills.length > 0 && source) await source.clear(ownerKey, captureId).catch(() => undefined);
      }
      // The set's mark is written whatever happens to the screen meanwhile (the pending row reads it).
      if (sent.kind === 'uploaded') {
        let setId = sent.set?.id ?? null;
        if (!setId) { const read = await getPhotoSet(bound.productId); setId = read.kind === 'ok' ? read.value?.id ?? null : null; }
        // OC-28 §8.2: a library-only set is bound at its 201 (an abandoned pick leaves nothing), then marked.
        if (setId && current.library) {
          await setCaptureProduct(ownerKey, captureId, { productId: bound.productId, productName: bound.productName, source: 'library' }).catch(() => undefined);
          // The tiles this 201 took are in the set now: a replace's set is exactly them, an append adds them to those before.
          const took = photos.filter((photo) => isLibraryIndex(photo.index)).map((photo) => photo.index);
          const sent = append !== null ? [...new Set([...(current.sent ?? []), ...took])] : took;
          const kept = libraryTiles.current.get(captureId);
          if (kept) libraryTiles.current.set(captureId, { ...kept, sent });
          if (mounted.current) setReview((latest) => (latest?.captureId === captureId ? { ...latest, sent } : latest));
        }
        if (setId) await markCaptureSetUploaded(ownerKey, captureId, setId, undefined, engine, current.library ? libraryHints.current.get(captureId) : null).catch(() => undefined);
        // OC-16b §4.6: the mark starts the binding over (pending until this set's start), so the list is read again.
        if (setId) void refresh();
      }
      if (!mounted.current) return;
      switch (sent.kind) {
        case 'uploaded': {
          // OC-36: too few credits stop only the start: the photos are kept, and the capture's row ("Aç") starts it later.
          if (startWaits) { setReview(null); setPhotoLine(`${t('objectCapture.photoModel.slots.uploaded')} ${t('objectCapture.photoModel.credits.low')}`); return; }
          line('objectCapture.photoModel.slots.uploaded');
          await startModel(bound.productId, captureId, engine);
          return;
        }
        case 'closed': line('objectCapture.photoModel.closed'); return;
        case 'consent': await askConsentAgain(); return;
        case 'inReview': line('objectCapture.photoModel.run.inReview'); return;
        default: line('objectCapture.errors.upload', { code: sent.code });
      }
    } finally {
      uploadInFlight.current = false;
      // OC-16b §4.5: reads dropped by this upload's `failedGen` bump are made again.
      if (mounted.current) { setUploading(false); setFailedReads((n) => n + 1); }
    }
  };

  /** OC-28 §8.3: the library-only grid's upload rules (an append: 1 to 12 - stored, no views); otherwise a new or replacing set. */
  const libraryOnlyReleased = PRODUCT_PHOTO_LIBRARY_ONLY_SENTENCES_RELEASED || productDepthCaptureEnabled();
  /** OC-28 §9: the replace question, while its sentence is released (or in the test build). */
  const replaceAskShown = PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED || productDepthCaptureEnabled();
  /** A tile the set already holds is selected: an append would send it again (409 PHOTO_DUPLICATE), so the upload replaces. */
  const sentSelected = (current: NonNullable<typeof review>): boolean =>
    !!current.sent?.length && current.choices.some((choice) => choice.slot !== null && current.sent!.includes(choice.index));
  /** The upload appends: chosen, offered by the set, and no tile of the set selected. */
  const appendActive = (current: NonNullable<typeof review>): boolean =>
    !!current.library?.append && current.library.set.kind === 'existing' && current.library.set.canAppend && !sentSelected(current);
  const rulesFor = (current: NonNullable<typeof review>): PhotoUploadRules =>
    appendActive(current) && current.library?.set.kind === 'existing' ? appendUploadRules(current.library.set.stored) : SET_UPLOAD_RULES;

  /**
   * OC-28 §8.2: the grid of a library-only session: its kept tiles over the product's set as the server has it now (create;
   * or replace / append, append only while no run uses the set and its sentences are released). Returns what it opened.
   */
  const openLibraryReview = async (captureId: string, bound: BoundProduct): Promise<NonNullable<typeof review> | null> => {
    setPrepareRetry(null);
    const [runRead, setRead] = await Promise.all([getPhotoModelRun(bound.productId), getPhotoSet(bound.productId)]);
    if (!mounted.current) return null;
    if (runRead.kind === 'closed' || setRead.kind === 'closed') { line('objectCapture.photoModel.closed'); return null; }
    if (runRead.kind !== 'ok' || setRead.kind !== 'ok') { line('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'); return null; }
    noteEngines(bound.productId, runRead.value);
    const set = librarySetMode(setRead.value, runRead.value.run);
    const kept = libraryTiles.current.get(captureId);
    const opened = { captureId, product: bound, stills: kept?.stills ?? [], choices: kept?.choices ?? [], ...(kept?.assetIds ? { assetIds: kept.assetIds } : {}),
      ...(kept?.sent ? { sent: kept.sent } : {}),
      // Append unless a kept tile was already sent (the set holds it): picked-but-unsent tiles keep the append (a replace would
      // drop the stored photos); sent ones reopen on replace.
      library: { set, append: libraryOnlyReleased && set.kind === 'existing' && set.canAppend && !kept?.sent?.length } };
    setReview(opened);
    return opened;
  };

  /**
   * OC-28 §8.1: "Galeriden ekle" in the form card: the start's checks without the camera (the preflight unless the replace
   * warning was just answered, the size PATCH), then the library-only grid for the product and the picker at once. The
   * product's session of this screen (and its tiles) is reused; otherwise a new id. OC-28 §13: from "Fotoğraf çek"
   * (`source` camera) the same, and the camera opens at once instead of the picker.
   */
  const startLibrary = async (replaceAccepted = false, source: 'library' | 'camera' = 'library') => {
    const chosen = product;
    if (!ownerKey || !form || !formReady || !chosen || photoBusy()) return;
    startInFlight.current = true; setStarting(true); setReplaceWarn(false);
    let opened: NonNullable<typeof review> | null;
    try {
      closePhotoFlow();
      if (!replaceAccepted) {
        const answer = await preflight(chosen.id);
        if (answer === 'stop') return;
        if (answer === 'warn') { if (mounted.current) setReplaceWarn(source); return; }
      }
      if (form.declared && sizeChanged(chosen.listed, form.declared)) {
        if (!(await saveProductSize(chosen.id, form.declared))) { line('objectCapture.errors.sizeSave'); return; }
        if (mounted.current) setProduct({ ...chosen, listed: cmSize(form.declared) });
      }
      if (!mounted.current) return;
      // This product's session: its tiles in this run of the app, else its stored library binding (after a restart), so
      // a product never gets a second library binding next to an old pending row.
      const known = [...libraryTiles.current.entries()].find(([, tiles]) => tiles.productId === chosen.id)?.[0]
        ?? libraryRowsRef.current.find((row) => row.binding.productId === chosen.id)?.captureId;
      const id = known ?? newLibraryId();
      libraryIds.current.add(id);
      const hint = materialHintOf(form.materialHints);
      if (hint) libraryHints.current.set(id, hint); else libraryHints.current.delete(id);
      opened = await openLibraryReview(id, { productId: chosen.id, productName: chosen.name });
    } finally {
      startInFlight.current = false;
      if (mounted.current) setStarting(false);
    }
    if (opened && opened.stills.length === 0) await (source === 'camera' ? addFromCamera(opened) : addFromLibrary(opened));
  };

  /**
   * OC-28 (spec §1): "Galeriden ekle", shown while its sentences are released (or in the test build) on a build with the
   * picker. The picked photos (at most 12 library tiles in all; one already shown is not added again) become tiles after
   * the stills, without a view; a line says how many could not be added.
   */
  const libraryShown = (PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED || productDepthCaptureEnabled()) && libraryPhotosAvailable();
  const addFromLibrary = async (opened?: NonNullable<typeof review>) => {
    const current = opened ?? reviewRef.current;
    if (!current || photoBusy()) return;
    const held = current.stills.filter((still) => isLibraryIndex(still.index)).length;
    if (held >= LIBRARY_PHOTO_MAX) { line('objectCapture.library.full'); return; }
    libraryInFlight.current = true; setPicking(true);
    try {
      const picked = await pickLibraryPhotos(LIBRARY_PHOTO_MAX - held, new Set(current.assetIds ?? []));
      if (!mounted.current || picked.kind === 'cancelled') return;
      if (picked.kind === 'unavailable') { line('objectCapture.library.unavailable'); return; }
      // The reasons go into the line (as `prepareFailed`'s code), so a device check can tell a refused encode from a failed one.
      setPhotoLine(picked.failed.length > 0 ? t('objectCapture.library.failed', { count: picked.failed.length, code: [...new Set(picked.failed)].join(', ') }) : null);
      if (picked.photos.length === 0) return;
      setReview((latest) => {
        if (!latest || latest.captureId !== current.captureId) return latest;
        let next = Math.max(LIBRARY_INDEX_BASE - 1, ...latest.stills.map((still) => still.index)) + 1;
        const added: PhotoStill[] = picked.photos.map((photo) => ({ index: next++, uri: photo.uri, target: 'library', sharpness: 0, turns: 0 }));
        return { ...latest, stills: [...latest.stills, ...added], choices: [...latest.choices, ...added.map((still) => ({ index: still.index, slot: null }))],
          assetIds: [...(latest.assetIds ?? []), ...picked.photos.flatMap((photo) => (photo.assetId ? [photo.assetId] : []))] };
      });
    } finally {
      libraryInFlight.current = false;
      if (mounted.current) setPicking(false);
    }
  };

  /**
   * OC-28 §13: "Fotoğraf çek", shown while its sentences are released (or in the test build) where "Galeriden ekle" is.
   * One plain camera still (any iPhone, no AR) is re-encoded and checked as a library photo, and becomes a tile after the
   * others, without a view (target `camera`, its own caption). Camera and library tiles share the 12 added photos.
   */
  const cameraShown = cameraStillsShown();
  const addFromCamera = async (opened?: NonNullable<typeof review>) => {
    const current = opened ?? reviewRef.current;
    if (!current || photoBusy()) return;
    const held = current.stills.filter((still) => isLibraryIndex(still.index)).length;
    if (held >= LIBRARY_PHOTO_MAX) { line('objectCapture.cameraStills.full'); return; }
    libraryInFlight.current = true; setPicking(true);
    try {
      const taken = await takeCameraPhoto();
      if (!mounted.current || taken.kind === 'cancelled') return;
      if (taken.kind === 'denied') { line('objectCapture.cameraStills.denied'); return; }
      if (taken.kind === 'unavailable') { line('objectCapture.cameraStills.unavailable'); return; }
      // The reason goes into the line (as the library's), so a device check can tell a refused encode from a failed one.
      if (taken.kind === 'failed') { setPhotoLine(t('objectCapture.cameraStills.failed', { code: taken.reason })); return; }
      setPhotoLine(null);
      setReview((latest) => {
        if (!latest || latest.captureId !== current.captureId) return latest;
        const index = Math.max(LIBRARY_INDEX_BASE - 1, ...latest.stills.map((still) => still.index)) + 1;
        const added: PhotoStill = { index, uri: taken.photo.uri, target: 'camera', sharpness: 0, turns: 0 };
        return { ...latest, stills: [...latest.stills, added], choices: [...latest.choices, { index, slot: null }] };
      });
    } finally {
      libraryInFlight.current = false;
      if (mounted.current) setPicking(false);
    }
  };

  /** §5.4: "Bir fotoğraf daha çek": the append (one more still in the capture's world frame), then the grid again. */
  const moreForReview = async () => {
    const current = reviewRef.current;
    if (!ownerKey || !current || !appendSource || appending.current || photoBusy()) return;
    // OC-28: only the capture's own stills count (library tiles are not frames of the capture).
    if (current.stills.filter((still) => !isLibraryIndex(still.index)).length >= PRODUCT_CAPTURE_MAX_FRAMES) { line('objectCapture.skeleton.appendFailed.full'); return; }
    appending.current = true;
    try {
      appended.current.add(current.captureId);
      await appendSource(ownerKey, current.captureId);
      const draft = await readProductCaptureDraft(ownerKey, current.captureId);
      if (!draft) throw Object.assign(new Error('DRAFT_UNREADABLE'), { code: 'DRAFT_UNREADABLE' });
      runProduct.current = current.product;
      setPhotoLine(null);
      // OC-40: the capture goes on from what the grid says now, the vendor's changes in it included.
      const views = await readCaptureViews(ownerKey, current.captureId);
      for (const choice of current.choices) if (choice.slot && choice.slot !== 'SIDE' && !isLibraryIndex(choice.index)) views.set(choice.index, choice.slot);
      void run(draftRunning(draft, views, await readCaptureAiCalls(ownerKey, current.captureId)), (options) => resumeGuidedCapture(ownerKey, current.captureId, options), current.captureId);
    } catch (failure) {
      if (mounted.current) setPhotoLine(appendFailureMessage(failure));
    } finally {
      appending.current = false;
    }
  };

  /**
   * §2.4 with §14 B2: the server first (run and set), then poll, start again or open the grid. The caller holds the guard.
   * OC-17 B3: a start asks for `preferred` (else the engine chosen for this set, kept in the binding) when the fresh read
   * still offers it; otherwise it has no body.
   */
  const continueWith = async (captureId: string, binding: CaptureProductBinding, preferred?: PhotoModelEngine) => {
    closePhotoFlow();
    failedGen.current += 1;
    const [runRead, setRead] = await Promise.all([getPhotoModelRun(binding.productId), getPhotoSet(binding.productId)]);
    if (!mounted.current) return;
    if (runRead.kind === 'closed' || setRead.kind === 'closed') { line('objectCapture.photoModel.closed'); return; }
    if (runRead.kind !== 'ok' || setRead.kind !== 'ok') { line('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'); return; }
    noteEngines(binding.productId, runRead.value);
    const action = pendingRowAction(binding, runRead.value, setRead.value);
    if (action === 'poll') {
      setModelRun(runRead.value.run);
      setModelFor((current) => ({ productId: binding.productId, captureId, poll: (current?.poll ?? 0) + 1 }));
    } else if (action === 'upload') {
      await openReview(captureId, { productId: binding.productId, productName: binding.productName });
    } else {
      const engine = DETAILED_ENGINE_SENTENCES_RELEASED ? startEngine(runRead.value.engines, preferred ?? binding.engine) : undefined;
      if (VENDOR_CREDIT_SENTENCES_RELEASED && startPriceOf(runRead.value.credits, runRead.value.engines, engine)?.low) { line('objectCapture.photoModel.credits.low'); return; }
      await startModel(binding.productId, captureId, engine);
    }
  };
  /** OC-36: "Yenile" under a balance that is too low: our team gives credits outside the app. */
  const refreshCredits = async (productId: string) => {
    const read = await getPhotoModelRun(productId);
    if (!mounted.current) return;
    if (read.kind === 'ok') { setPhotoLine(null); noteEngines(productId, read.value); }
    else line(read.kind === 'closed' ? 'objectCapture.photoModel.closed' : 'objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE');
  };
  /** A pending row ("Aç"): one photo action at a time. */
  const continuePending = async (captureId: string, binding: CaptureProductBinding) => {
    if (!ownerKey || photoBusy()) return;
    pendingInFlight.current = true; setPendingBusy(true);
    try { await continueWith(captureId, binding); } finally {
      pendingInFlight.current = false;
      // OC-16b §4.5: reads dropped by this action's `failedGen` bump are made again.
      if (mounted.current) { setPendingBusy(false); setFailedReads((n) => n + 1); }
    }
  };
  /**
   * OC-16b §4.4: "Tekrar dene" for a failed run (its row, or the result section in the same session). The guard is taken
   * before any await; the binding is read fresh (the listed one may predate the start's mark). `again` asks the server
   * (`pendingRowAction`: same set → start, else the grid); `photos` opens the grid. The failed runs are read again after.
   */
  const retryFailed = async (captureId: string, failedRun: PhotoModelRun) => {
    if (!ownerKey || photoBusy()) return;
    pendingInFlight.current = true; setPendingBusy(true);
    failedGen.current += 1;
    setFailed((current) => { const next = { ...current }; delete next[captureId]; return next; });
    try {
      const binding = await getCaptureProduct(ownerKey, captureId);
      if (!binding || !mounted.current) return;
      const action = failedRunAction(binding, { run: failedRun }) ?? 'again';
      if (action === 'none') return;
      if (action === 'photos') {
        closePhotoFlow();
        await openReview(captureId, { productId: binding.productId, productName: binding.productName });
      } else await continueWith(captureId, binding, failedRun.engine);
    } finally {
      pendingInFlight.current = false;
      if (mounted.current) { setPendingBusy(false); setFailedReads((n) => n + 1); }
    }
  };
  const removeFinished = async (row: FinishedRow) => {
    if (!ownerKey || photoBusy()) return;
    await deleteProductDepthCapture(ownerKey, row.entry.captureId).catch(() => undefined);
    await removeCaptureViews(ownerKey, row.entry.captureId);
    await removeCaptureProduct(ownerKey, row.entry.captureId).catch(() => undefined);
    if (reviewRef.current?.captureId === row.entry.captureId) setReview(null);
    void refresh();
  };
  /** OC-28 §8.2: "Sil" on a library row: only the binding (and the session's tiles) go; there is no capture. */
  const removeLibrary = async (captureId: string) => {
    if (!ownerKey || photoBusy()) return;
    await removeCaptureProduct(ownerKey, captureId).catch(() => undefined);
    libraryTiles.current.delete(captureId);
    if (reviewRef.current?.captureId === captureId) setReview(null);
    void refresh();
  };
  /** §2.3 after a start refused for its size: the corrected size is saved on the product, then the same photos start again. */
  const fixSizeAndStart = async () => {
    const fix = sizeFix;
    // Only the refused product's size is saved: the form must show that product (never another one's fields).
    if (!fix || !form?.declared || product?.id !== fix.productId || photoBusy()) return;
    const declared = form.declared;
    startInFlight.current = true; setStarting(true);
    try {
      if (!(await saveProductSize(fix.productId, declared))) { line('objectCapture.errors.sizeSave'); return; }
      if (mounted.current) setProduct((current) => (current?.id === fix.productId ? { ...current, listed: cmSize(declared) } : current));
      startInFlight.current = false;
      await startModel(fix.productId, fix.captureId, fix.engine);
    } finally {
      startInFlight.current = false;
      if (mounted.current) setStarting(false);
    }
  };
  // The card's one request for a photo: the measured (finished) capture takes more stills in its own world frame,
  // then is measured again (the run's `finished` outcome). Earlier frames stay as they are.
  const appendSource = productCaptureAppendSource();
  /** `failed`: the failed card's append (§12 I4), without a side to suggest. OC-40: either ends when the vendor finishes. */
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
      // OC-14 §4: the side the card asks for is the capture's first suggestion.
      const asked = !failed && skeleton?.stage === 'done' ? singleRequest(skeleton) : null;
      const single = draftRunning(draft, await readCaptureViews(ownerKey, captureId), await readCaptureAiCalls(ownerKey, captureId));
      const running = asked?.kind === 'photo' ? { ...single, start: { ...single.start, appendSide: asked.side } } : single;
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
    // OC-15 P2 §2.4: a draft started for a product keeps it (the native header's, with the stored binding's name).
    const stored = entry.productId ? (await listCaptureProducts(ownerKey))[entry.captureId] : undefined;
    runProduct.current = entry.productId
      ? { productId: entry.productId, productName: stored?.productId === entry.productId ? stored.productName : productNames.current.get(entry.productId) ?? '' } : null;
    if (entry.productId) closePhotoFlow();
    void run(draftRunning(draft, await readCaptureViews(ownerKey, entry.captureId), await readCaptureAiCalls(ownerKey, entry.captureId)), (options) => resumeGuidedCapture(ownerKey, entry.captureId, options), undefined, entry.captureId);
  };
  const retry = () => {
    const last = lastRun.current;
    if (!last) return;
    runProduct.current = last.product;
    void run(last.running, last.launch);
  };
  const remove = async (entry: ProductCaptureEntry) => {
    if (!ownerKey) return;
    await deleteProductDepthCapture(ownerKey, entry.captureId).catch(() => undefined);
    await removeCaptureViews(ownerKey, entry.captureId);
    void refresh();
  };
  /**
   * Review M1: a refused grant (for example CONSENT_OUTDATED after a newer text, with a stale `/me`) shows the approved
   * `consent.grantFailed` on the card and reads the account again, so the card can show the newest text.
   */
  const answerConsent = async (grant: boolean) => {
    setConsentBusy(true); setConsentError(null);
    try { await (grant ? consent.give() : consent.decline()); }
    catch {
      if (mounted.current) setConsentError(t('objectCapture.consent.grantFailed'));
      await queryClient.invalidateQueries({ queryKey: ['me'] }).catch(() => undefined);
    } finally { if (mounted.current) setConsentBusy(false); }
  };
  const label = (key: string) => <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t(key)}</Text>;
  const vendorBuild = build === 'vendor';
  // OC-28 §11.7: a phone with only the library path (no camera capture, no "Fotoğraf çek") reads the library entry's
  // title and hint once they are released (held; the test build shows them).
  const libraryWording = libraryEntryWording(libraryOnlyScreen);
  const photoConsent = consent.state === 'granted';
  const shownOpenRuns = Object.entries(openRuns).filter(([productId]) => productId !== modelFor?.productId);
  // OC-16b §4.3: a started capture whose run FAILED (pending wins over a stale failed entry); the result section's own
  // capture is not listed (its retry is there).
  const failureOf = (row: FinishedRow) => (isStartedCaptureProduct(row.binding) ? failed[row.entry.captureId] ?? null : null);
  // A pending row's capture already open in the grid is not listed twice; the test build lists only bound captures.
  const finishedRows = finished.filter((row) => (row.binding
    ? isPendingCaptureProduct(row.binding) || (!!failureOf(row) && row.entry.captureId !== modelFor?.captureId)
    : vendorBuild && !row.entry.productId)
    && row.entry.captureId !== review?.captureId);
  // OC-28 §8.2: the library rows shown (pending, or failed and not the result section's), never the open grid's.
  const libraryListed = libraryRows.filter((row) => (isPendingCaptureProduct(row.binding)
    || (isStartedCaptureProduct(row.binding) && !!failed[row.captureId] && row.captureId !== modelFor?.captureId)) && row.captureId !== review?.captureId);
  /** OC-36: "Aç" on an uploaded set starts its model: the price and the balance stand above it. */
  const pendingCredits = (captureId: string, binding: CaptureProductBinding | null) => (binding && binding.setUploadedAt !== null
    ? <PhotoCredits testID={`guided-pending-credits-${captureId}`} price={priceFor(binding.productId, binding.engine)} busy={pendingBusy}
      onRefresh={() => { void refreshCredits(binding.productId); }} /> : null);
  const reviewEngine = review ? engineChipsFor(review.product.productId) : null;
  const resultRetry = modelFor?.captureId && modelRun?.status === 'FAILED' && failedReasonAction(modelRun.reason) !== 'none'
    ? { captureId: modelFor.captureId, run: modelRun } : null;

  return <Screen scroll keyboardInsets>
    <AppBar title={t(libraryWording ? 'objectCapture.libraryEntry.title' : vendorBuild ? 'objectCapture.guided.vendorTitle' : 'objectCapture.guided.title')} back safeArea={false} />
    <View testID="guided-capture" style={{ gap: spacing[4] }}>
      <Text testID="guided-entry-hint" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(libraryWording ? 'objectCapture.libraryEntry.hint' : vendorBuild ? 'objectCapture.guided.vendorEntryHint' : 'objectCapture.guided.entryHint')}</Text>
      {consent.state === 'loading' && <Spinner />}
      {consent.state === 'ask' && consent.text && <ConsentCard testID="guided-capture-consent" text={consent.text} busy={consentBusy} error={consentError}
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
      {consentProblem && consent.state === 'granted' && <Card testID="guided-consent-needed" style={{ gap: spacing[3] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.consent.needed')}</Text>
        <Button testID="guided-consent-give" size="sm" variant="secondary" onPress={() => { setConsentProblem(false); void consent.undecline(); }}>{t('objectCapture.consent.rowGive')}</Button>
      </Card>}
      {consent.state === 'granted' && <>
        {/* OC-15 P2 §2.2: the product first (optional in the test build, which goes on as before without one). */}
        {product ? <Card testID="guided-product" style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{product.name}</Text>
          {product.listed && <Text testID="guided-size-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.guided.sizeFromProduct')}</Text>}
          <Button testID="guided-product-change" size="sm" variant="secondary" disabled={busy || starting}
            onPress={() => { setProduct(null); setReplaceWarn(false); }}>{t('objectCapture.guided.changeProduct')}</Button>
        </Card> : <GuidedProductStep products={products} requestedId={requestUsed ? undefined : requestedProduct} onPick={pickProduct} />}
        {(!vendorBuild || product) && <Card style={{ gap: spacing[3] }}>
          {/* The form note is about the camera capture: only where the camera capture is offered. */}
          {cameraCapture && <Text testID="guided-form-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(vendorBuild ? 'objectCapture.guided.vendorFormNote' : 'objectCapture.guided.formNote')}</Text>}
          {!vendorBuild && label('objectCapture.guided.size')}
          {(['width', 'depth', 'height'] as const).map((key) => <Field key={key} testID={`guided-size-${key}`} label={t(`objectCapture.guided.${key}`)}
            keyboardType="decimal-pad" value={input[key]} onChangeText={(text) => setInput({ ...input, [key]: text })} />)}
          {!form && <ErrorText testID="guided-size-error" style={{ color: colors.danger }}>{t('objectCapture.guided.sizeInvalid')}</ErrorText>}
          <Field testID="guided-hint" label={t('objectCapture.guided.hint')} value={input.hint} maxLength={200}
            onChangeText={(hint) => setInput({ ...input, hint })} />
          {cameraCapture && <Button testID="guided-start" accessibilityLabel={t('objectCapture.guided.start')} loading={busy || starting} disabled={!formReady || busy || starting || pendingBusy || uploading || startingModel}
            onPress={() => { void start(); }}>{t('objectCapture.guided.start')}</Button>}
          {/* OC-28 §8.1: the library-only start (the approved "Galeriden ekle"), with the start's checks and no camera. */}
          {product && libraryShown && <Button testID="guided-library-start" variant="secondary" accessibilityLabel={t('objectCapture.library.add')}
            disabled={!formReady || busy || starting || pendingBusy || uploading || startingModel || picking}
            onPress={() => { void startLibrary(); }}>{t('objectCapture.library.add')}</Button>}
          {/* OC-28 §13: "Fotoğraf çek" (plain camera stills, any iPhone), the same start, then the camera (held sentences). */}
          {product && cameraShown && <Button testID="guided-camera-start" variant="secondary" accessibilityLabel={t('objectCapture.cameraStills.take')}
            disabled={!formReady || busy || starting || pendingBusy || uploading || startingModel || picking}
            onPress={() => { void startLibrary(false, 'camera'); }}>{t('objectCapture.cameraStills.take')}</Button>}
        </Card>}
        {replaceWarn && <Card testID="guided-replace-warn" style={{ gap: spacing[3] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.photoModel.slots.replaceWarnRun')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="guided-replace-go" size="sm" disabled={starting}
              onPress={() => { void (replaceWarn === 'capture' ? start(true) : startLibrary(true, replaceWarn)); }}>{t('objectCapture.flow.continue')}</Button>
            <Button testID="guided-replace-keep" size="sm" variant="secondary" onPress={() => setReplaceWarn(false)}>{t('common.cancel')}</Button>
          </View>
        </Card>}
        {/* OC-36: runs that go on (or ended READY) without this screen; "Aç" shows the run as after a start. */}
        {shownOpenRuns.length > 0 && <Card testID="guided-open-runs" style={{ gap: spacing[3] }}>
          {shownOpenRuns.map(([productId, item]) => <View key={productId} testID={`guided-open-run-${productId}`} style={{ gap: spacing[2] }}>
            {!!item.name && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{item.name}</Text>}
            {[...photoModelRunLines(item.run, t), photoModelWaitLine(item.run, t)].map((text) => text && <Text key={text} maxFontSizeMultiplier={MAX_FONT_SCALE}>{text}</Text>)}
            {isOpenRun(item.run) && <Button testID={`guided-open-run-show-${productId}`} size="sm" disabled={busy || pendingBusy || uploading || starting || startingModel}
              onPress={() => { if (!photoBusy()) { closePhotoFlow(); showRun(productId, item.captureId, item.run); } }}>{t('objectCapture.pendingOpen')}</Button>}
          </View>)}
        </Card>}
        {/* OC-15 P2 §2.4: finished, bound captures whose model did not start (the server is asked first); pre-P2 ones: "Sil".
            OC-16b §4.3: a started capture whose run FAILED: the product, the status, the reason and "Tekrar dene". */}
        {(finishedRows.length > 0 || libraryListed.length > 0) && <Card testID="guided-finished" style={{ gap: spacing[3] }}>
          {finishedRows.map((row) => {
            const failure = failureOf(row);
            const reasonLine = failure ? photoModelReasonLine(failure.run, t) : null;
            const disabled = busy || pendingBusy || uploading || starting || startingModel;
            return <View key={row.entry.captureId} style={{ gap: spacing[2] }}>
              {failure ? <>
                {!!row.binding?.productName && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{row.binding.productName}</Text>}
                <Text testID={`guided-failed-${row.entry.captureId}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.photoModel.run.FAILED')}</Text>
                {reasonLine && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{reasonLine}</Text>}
              </> : <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{!row.binding ? t('objectCapture.guided.result.finished', { count: row.entry.frameCount })
                : row.binding.setUploadedAt !== null && row.binding.productName ? t('objectCapture.libraryOnly.pendingRow', { product: row.binding.productName })
                : row.binding.productName ? t('objectCapture.pendingRow', { product: row.binding.productName }) : t('objectCapture.pendingRowNoName')}</Text>}
              {failure && failure.action === 'again' && row.binding && <PhotoCredits testID={`guided-failed-credits-${row.entry.captureId}`} price={priceFor(row.binding.productId, failure.run.engine)} />}
              {!failure && pendingCredits(row.entry.captureId, row.binding)}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
                {failure ? failure.action !== 'none' && <Button testID={`guided-failed-retry-${row.entry.captureId}`} size="sm" loading={pendingBusy} disabled={disabled}
                  onPress={() => { void retryFailed(row.entry.captureId, failure.run); }}>{t('objectCapture.guided.retry')}</Button>
                  : row.binding && <Button testID={`guided-pending-${row.entry.captureId}`} size="sm" loading={pendingBusy} disabled={disabled}
                    onPress={() => { if (row.binding) void continuePending(row.entry.captureId, row.binding); }}>{t('objectCapture.pendingOpen')}</Button>}
                <Button testID={`guided-finished-delete-${row.entry.captureId}`} size="sm" variant="secondary" disabled={disabled}
                  onPress={() => { void removeFinished(row); }}>{t('objectCapture.guided.delete')}</Button>
              </View>
            </View>;
          })}
          {/* OC-28 §8.2: library-only sets: pending (uploaded, not started) or failed, as the capture rows; "Sil" drops the binding. */}
          {libraryListed.map((row) => {
            const failure = failed[row.captureId] ?? null;
            const reasonLine = failure ? photoModelReasonLine(failure.run, t) : null;
            const disabled = busy || pendingBusy || uploading || starting || startingModel;
            return <View key={row.captureId} testID={`guided-library-row-${row.captureId}`} style={{ gap: spacing[2] }}>
              {!!row.binding.productName && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{row.binding.productName}</Text>}
              {failure ? <>
                <Text testID={`guided-failed-${row.captureId}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.photoModel.run.FAILED')}</Text>
                {reasonLine && <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{reasonLine}</Text>}
              </> : libraryOnlyReleased && <Text testID={`guided-library-pending-${row.captureId}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>
                {t('objectCapture.libraryOnly.pendingRow', { product: row.binding.productName })}</Text>}
              {failure && failure.action === 'again' && <PhotoCredits testID={`guided-failed-credits-${row.captureId}`} price={priceFor(row.binding.productId, failure.run.engine)} />}
              {!failure && pendingCredits(row.captureId, row.binding)}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
                {failure ? failure.action !== 'none' && <Button testID={`guided-failed-retry-${row.captureId}`} size="sm" loading={pendingBusy} disabled={disabled}
                  onPress={() => { void retryFailed(row.captureId, failure.run); }}>{t('objectCapture.guided.retry')}</Button>
                  : <Button testID={`guided-pending-${row.captureId}`} size="sm" loading={pendingBusy} disabled={disabled}
                    onPress={() => { void continuePending(row.captureId, row.binding); }}>{t('objectCapture.pendingOpen')}</Button>}
                <Button testID={`guided-finished-delete-${row.captureId}`} size="sm" variant="secondary" disabled={disabled}
                  onPress={() => { void removeLibrary(row.captureId); }}>{t('objectCapture.guided.delete')}</Button>
              </View>
            </View>;
          })}
        </Card>}
        {cameraCapture && drafts.length > 0 && <Card testID="guided-drafts" style={{ gap: spacing[3] }}>
          {label('objectCapture.guided.drafts')}
          {drafts.map((entry) => <View key={entry.captureId} style={{ gap: spacing[2] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.guided.draftRow', { template: entry.templateNone ? t('objectCapture.guided.otherProduct')
              : t(`objectCapture.guided.templates.${entry.templateId}`), frames: entry.frameCount })}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
              <Button testID={`guided-resume-${entry.captureId}`} size="sm" disabled={busy} onPress={() => { void resume(entry); }}>{t('objectCapture.guided.resume')}</Button>
              <Button testID={`guided-delete-${entry.captureId}`} size="sm" variant="secondary" disabled={busy} onPress={() => { void remove(entry); }}>{t('objectCapture.guided.delete')}</Button>
            </View>
          </View>)}
        </Card>}
      </>}
      {result && <Text testID="guided-result" maxFontSizeMultiplier={MAX_FONT_SCALE}>{result}</Text>}
      {/* OC-15 P2: the photo sections only while the photos' consent holds. */}
      {review && photoConsent && <PhotoReviewSection stills={review.stills} choices={review.choices} busy={uploading || busy || startingModel || picking} onChoose={chooseSlot}
        engine={reviewEngine ? { ...reviewEngine, onChoose: (engine) => chooseEngine(review.product.productId, engine) } : undefined}
        price={priceFor(review.product.productId, reviewEngine?.chosen)} onRefreshCredits={() => { void refreshCredits(review.product.productId); }}
        onUpload={() => { void uploadReview(); }} onMore={appendSource && !review.library ? () => { void moreForReview(); } : undefined}
        onLibrary={libraryShown ? () => { void addFromLibrary(); } : undefined} rules={rulesFor(review)}
        // OC-28 §13: not on a capture's grid, which has its own camera ("Bir fotoğraf daha çek").
        onCamera={cameraShown && !(appendSource && !review.library) ? () => { void addFromCamera(); } : undefined}
        setMode={review.library && libraryOnlyReleased && review.library.set.kind === 'existing' ? {
          stored: review.library.set.stored, append: appendActive(review), canAppend: review.library.set.canAppend && !sentSelected(review),
          blocked: !review.library.set.canAppend,
          onAppend: (append) => setReview((current) => (current?.library ? { ...current, library: { ...current.library, append } } : current)),
        } : undefined} />}
      {replaceAsk && review && photoConsent && <Card testID="photo-replace-ask" style={{ gap: spacing[3] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.replaceAsk.warn')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
          <Button testID="photo-replace-go" size="sm" disabled={uploading} onPress={() => { void uploadReview(true); }}>{t('objectCapture.flow.continue')}</Button>
          <Button testID="photo-replace-keep" size="sm" variant="secondary" onPress={() => setReplaceAsk(false)}>{t('common.cancel')}</Button>
        </View>
      </Card>}
      {photoLine && <Text testID="photo-line" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{photoLine}</Text>}
      {prepareRetry && photoConsent && <Button testID="photo-prepare-retry" variant="secondary" disabled={uploading || pendingBusy}
        onPress={() => { if (prepareRetry.kind === 'open') { if (!photoBusy()) void openReview(prepareRetry.captureId, prepareRetry.bound); } else void uploadReview(); }}>{t('common.retry')}</Button>}
      {retryStart && photoConsent && <Button testID="photo-start-retry" variant="secondary" disabled={uploading || startingModel || pendingBusy}
        onPress={() => retryStartModel(retryStart.productId, retryStart.captureId, retryStart.engine)}>{t('objectCapture.guided.retry')}</Button>}
      {sizeFix && photoConsent && <Button testID="photo-size-retry" variant="secondary" disabled={!form?.declared || product?.id !== sizeFix.productId || starting || startingModel}
        onPress={() => { void fixSizeAndStart(); }}>{t('objectCapture.guided.retry')}</Button>}
      {modelFor && photoConsent && resultRetry && failedReasonAction(resultRetry.run.reason) === 'again'
        && <PhotoCredits testID="photo-result-credits" price={priceFor(modelFor.productId, resultRetry.run.engine)} />}
      {modelFor && photoConsent && <PhotoModelResult run={modelRun} timedOut={pollTimedOut}
        onRetry={resultRetry ? () => { void retryFailed(resultRetry.captureId, resultRetry.run); } : undefined}
        onRefresh={() => setModelFor((current) => (current ? { ...current, poll: current.poll + 1 } : current))}
        // OC-37: the model's own screen on the phone once its sentences are read; until then the panel page.
        onOpen={() => (VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED ? router.push(vendorModelHref(modelFor.productId))
          : router.push({ pathname: '/vendor-panel', params: { path: photoModelPanelPath(modelFor.productId) } }))} />}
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
