import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import i18n from '../i18n';
import { productDepthCaptureEnabled, unsupportedError, type ProductCaptureSide, type ProductCaptureSize, type ProductCaptureTemplateId } from './depthCapture';
import type { AiFace } from './captureAi';
import type { TurnMode } from './guidance';
import { guidedErrorCode } from './guidedController';

/**
 * OC-12 S4R-5: the live guided capture's bridge (ProductDepthCapture.swift). The native host is full screen; while it is
 * up the RN screen beneath stays mounted and drives it: it listens to `onProductCaptureSignals` and
 * `onProductCaptureAction`, runs the rule engine (guidance.ts) and answers with `setProductCaptureGuidance`,
 * `setProductCaptureNotShot` and `captureProductStill`. Test stack only (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`).
 */

/** The form's answers (§12.1.1): sizes in metres; `declaredUnseen` from "against a wall" (the back). */
export type GuidedCaptureForm = {
  templateId: ProductCaptureTemplateId;
  declared: ProductCaptureSize | null;
  againstWall: boolean;
  bottomVisible: boolean;
  materialHints: Record<string, string>;
  declaredUnseen: ProductCaptureSide[];
  /**
   * OC-15 P2 §8.3: the vendor build starts without a template (the header's `templateNone`, no recognise call) and in
   * "both" (no mode chips). Absent in the test build (the host's defaults: a template to confirm, "both").
   */
  templateNone?: true;
  captureMode?: 'both';
  /**
   * OC-15 P2 §14.2: the catalogue product the capture is for (a UUID). The native header keeps it (draft, manifest, list
   * rows) so a capture killed mid-way keeps its binding; anything but a UUID is dropped natively.
   */
  productId?: string;
};

export type GuidedCaptureResult =
  | { status: 'finished' | 'paused'; captureId: string; frameCount: number; endReason: string }
  | { status: 'cancelled' };

export type GuidedStill = {
  index: number; target: string; role: 'view' | 'closeup'; highResolution: boolean; depth: boolean; mask: boolean;
  sharpness: number; frameCount: number;
  /**
   * OC-12 §20.2, for the coverage rules: the still's camera-to-world transform (16 numbers, column-major), its own mask's
   * margin to the frame's edges (a share of the side; 0 when it touches one) and the raw depth box measured with it.
   * Null when the host did not send them.
   */
  transform: number[] | null; maskMargin: number | null; measuredSize: ProductCaptureSize | null;
  /**
   * OC-12 §21.3: with the turn tracked, the still's own alignment to the reference (its yaw in radians, shift in m, RMS,
   * inlier share, iterations, accepted); null without tracking or enough product points.
   */
  turn?: StillTurn | null;
};
export type StillTurn = {
  yaw: number; shiftX: number; shiftZ: number; rms: number | null; inliers: number; iterations: number; accepted: boolean;
  /** Flow v3 review (finding 4): the outline's inlier share and whether the turn half a turn away fit as well (never accepted). */
  outline?: number; ambiguous?: boolean;
};

/** OC-12 §21.3: the dial of the five sides (front, right, back, left, top): seen (filled), missing (outlined), off (not required). */
export type DialSide = 'front' | 'right' | 'back' | 'left' | 'top';
export type DialState = Record<DialSide, 'seen' | 'missing' | 'off'> & { label: string };

/**
 * The host's actions: its buttons, a tap on the product, a choice button JS put up (`choice`, with its id) and the AR
 * measure lines' "Doğru" (`sizeConfirmed`, with the confirmed size in metres).
 */
export type GuidedAction = 'shutter' | 'notShot' | 'productPicked' | 'choice' | 'sizeConfirmed';
export type GuidedActionDetail = { id?: string; size?: ProductCaptureSize };
/** OC-12 §20.1: a button JS shows under the line (the AI's "Onayla" / "Değiştir", the template chips, the photo route). */
export type GuidedChoice = { id: string; label: string };
export const GUIDED_CHOICE_ID = /^[a-z][a-z0-9_:]{0,40}$/;
export const MAX_GUIDED_CHOICES = 8;

type GuidedModule = {
  startProductDepthCapture(ownerKey: string, labels: Record<string, string>, options: Record<string, unknown>): Promise<unknown>;
  setProductCaptureGuidance(state: { line: string; progress: string; notShotEnabled: boolean; choices?: GuidedChoice[] }): Promise<void>;
  setProductCaptureNotShot(targets: string[]): Promise<void>;
  captureProductStill(request: { target: string; role: string; part: string | null; auto: boolean }): Promise<unknown>;
  addListener(event: 'onProductCaptureSignals' | 'onProductCaptureAction', listener: (body: unknown) => void): { remove(): void };
};
const FUNCTIONS = ['startProductDepthCapture', 'setProductCaptureGuidance', 'setProductCaptureNotShot', 'captureProductStill', 'addListener'] as const;
/** OC-12 §19: optional (never in FUNCTIONS), so a client without it keeps the capture. */
type DiagnosticsModule = { appendProductCaptureDiagnostics?(fields: Record<string, DiagnosticsValue>): Promise<unknown> };
export type DiagnosticsValue = string | number | boolean;
/**
 * OC-12 §20: the flow v2 functions, optional too (outside FUNCTIONS): a client without them keeps the capture, with the
 * template left as started, no automatic end and no AI crops (the AI calls then fall back to the rules).
 */
type FlowModule = {
  setProductCaptureTemplate?(templateId: string): Promise<unknown>;
  /** OC-14 template optional: the capture goes on without a template. */
  setProductCaptureNoTemplate?(): Promise<unknown>;
  /** OC-12 §21: the start choice and a stored still's face label. */
  setProductCaptureTurnMode?(mode: string): Promise<unknown>;
  setProductCaptureFrameLabel?(index: number, face: string, confidence: number | null): Promise<unknown>;
  endProductCapture?(kind: string): Promise<unknown>;
  prepareProductCaptureAiImage?(index: number): Promise<unknown>;
  setProductCaptureUnseen?(sides: string[]): Promise<unknown>;
  /** OC-12 §23 P1b: the vendor's "Çevirdim" (or a chip's answer) as a yaw (radians); P1 follow-up 2: the dropped sides. */
  setProductCaptureTurned?(delta: number, replace: boolean): Promise<unknown>;
  setProductCaptureDropped?(sides: string[]): Promise<unknown>;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function native(): GuidedModule | null {
  if (Platform.OS !== 'ios') return null;
  const mod = requireOptionalNativeModule<Partial<GuidedModule>>('KeyifCapabilities');
  return mod && FUNCTIONS.every((name) => typeof mod[name] === 'function') ? (mod as GuidedModule) : null;
}

export function guidedCaptureAvailable(): boolean { return native() !== null; }

/**
 * The native host's button labels, its first line (before JS's engine speaks) and its own lines while ARKit is stopped
 * (OC-12 §19): `failed` keeps a `{code}` the host fills with ARKit's code.
 */
export function guidedCaptureLabels(): Record<string, string> {
  return Object.fromEntries((['shutter', 'notShot', 'pause', 'finish', 'cancel', 'pickProduct', 'retry', 'interrupted', 'resumed', 'failed',
    'measureConfirm', 'measureAgain', 'measureWidth', 'measureDepth', 'measureHeight', 'measureTyped', 'decimal'] as const)
    .map((key) => [key, i18n.t(`objectCapture.guided.native.${key}`, key === 'failed' ? { code: '{code}' }
      : key.startsWith('measure') && key !== 'measureConfirm' && key !== 'measureAgain' ? { value: '{value}' } : undefined)]));
}

/** The codes the native start/resume rejects with (CapabilitiesModule.swift), and the bridge's own. */
export const GUIDED_ERROR_CODES = ['STORAGE_FAILED', 'STORAGE_FULL', 'INTERRUPTED', 'NOT_READY', 'BUSY', 'CAMERA_DENIED', 'UNSUPPORTED',
  'NOT_FOUND', 'INVALID_ARGUMENT', 'CAPTURE_FAILED'] as const;

/**
 * OC-12 §19: the guided screen's own sentence for a failed start or resume, with the code in it (the shared
 * `objectCapture.errors.*` are the released vendor flow's and are not used here). An unknown code reads as `UNKNOWN`'s.
 */
export function guidedCaptureErrorMessage(error: unknown): string {
  const code = guidedErrorCode(error);
  const key = (GUIDED_ERROR_CODES as readonly string[]).includes(code) ? code : 'UNKNOWN';
  return i18n.t(`objectCapture.guided.errors.${key}`, { code });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function resultOf(value: unknown): GuidedCaptureResult {
  if (isRecord(value) && value.status === 'cancelled') return { status: 'cancelled' };
  if (isRecord(value) && (value.status === 'finished' || value.status === 'paused') && typeof value.captureId === 'string'
    && UUID.test(value.captureId) && Number.isInteger(value.frameCount) && (value.frameCount as number) >= 0 && typeof value.endReason === 'string') {
    return { status: value.status, captureId: value.captureId, frameCount: value.frameCount as number, endReason: value.endReason };
  }
  throw Object.assign(new Error('CAPTURE_FAILED'), { code: 'CAPTURE_FAILED' });
}

/**
 * OC-12 §19: with the test-stack flag on, the host keeps its diagnostics file (ProductDepthDiagnostics.swift,
 * Documents/ProductDepthDiagnostics/<yyyy-MM-dd>.jsonl); without the flag the option is not sent.
 */
const diagnosticsOption = (): { diagnostics?: true } => (productDepthCaptureEnabled() ? { diagnostics: true } : {});

/** OC-12 P2.5: `record: true` only with the recorder's enable path (recording.ts `recordingStartOption`) and the test-stack flag; else no key. */
export type GuidedStartOptions = { record?: true };
const recordOption = (options: GuidedStartOptions): { record?: true } => (options.record === true && productDepthCaptureEnabled() ? { record: true } : {});

/** Starts a new capture; resolves when the vendor finishes, pauses or cancels. Rejects with the native code. */
export async function startGuidedCapture(ownerKey: string, form: GuidedCaptureForm, options: GuidedStartOptions = {}): Promise<GuidedCaptureResult> {
  const mod = native();
  if (!mod) throw unsupportedError();
  return resultOf(await mod.startProductDepthCapture(ownerKey, guidedCaptureLabels(), { ...form, ...diagnosticsOption(), ...recordOption(options) }));
}

/** Resumes a paused capture from its draft (its form answers are in the draft). */
export async function resumeGuidedCapture(ownerKey: string, captureId: string, options: GuidedStartOptions = {}): Promise<GuidedCaptureResult> {
  const mod = native();
  if (!mod) throw unsupportedError();
  return resultOf(await mod.startProductDepthCapture(ownerKey, guidedCaptureLabels(), { resumeCaptureId: captureId, ...diagnosticsOption(), ...recordOption(options) }));
}

/**
 * OC-12 §19: JS's own decision line for the diagnostics file (the prompt key, the shutter state, the step id, a still's
 * code; never the line or a hint). Only with the test-stack flag and a client that has the function; never fails.
 */
export function appendGuidedDiagnostics(fields: Record<string, DiagnosticsValue>): void {
  if (!productDepthCaptureEnabled() || !native()) return;
  const mod = requireOptionalNativeModule<DiagnosticsModule>('KeyifCapabilities');
  if (typeof mod?.appendProductCaptureDiagnostics !== 'function') return;
  void mod.appendProductCaptureDiagnostics(fields).catch(() => undefined);
}

/**
 * The line, the progress, whether "Çekilmedi" works, the choice buttons (none: an empty list clears them) and (§21.3) the
 * dial of the five sides.
 */
export async function setGuidedLine(line: string, progress: string, notShotEnabled: boolean, choices: readonly GuidedChoice[] = [],
  dial: DialState | null = null): Promise<void> {
  const shown = choices.filter((c) => GUIDED_CHOICE_ID.test(c.id) && c.label.trim() !== '').slice(0, MAX_GUIDED_CHOICES);
  await native()?.setProductCaptureGuidance({ line, progress, notShotEnabled, choices: shown.map((c) => ({ id: c.id, label: c.label })),
    ...(dial ? { dial: { ...dial } } : {}) });
}

/** OC-12 §21.3: the start choice into the host (it tracks the product's turn unless walking); false without the function. */
export async function setGuidedTurnMode(mode: TurnMode): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureTurnMode !== 'function') return false;
  return (await mod.setProductCaptureTurnMode(mode)) === true;
}

/**
 * OC-12 §23 P1b: the vendor's "Çevirdim" into the host's turn tracker: the product turned by `delta` radians (the
 * tracker's sign: -π/2 shows the right side), or with `replace` the chip's answer for the last tap; false without the
 * function or when the host refused it (walking, no reference yet, a still being written).
 */
export async function setGuidedTurned(delta: number, replace: boolean): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureTurned !== 'function' || !Number.isFinite(delta)) return false;
  return (await mod.setProductCaptureTurned(delta, replace)) === true;
}

/** OC-12 §23 P1 follow-up 2: the sides the capture dropped, into the manifest's `droppedRequests`; false without the function. */
export async function setGuidedDropped(sides: readonly string[]): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureDropped !== 'function') return false;
  return (await mod.setProductCaptureDropped([...sides])) === true;
}

/** OC-12 §21.2: a stored still's label into its manifest frame (`face`, and `faceConfidence` for the AI's); false without the function. */
export async function setGuidedFrameLabel(index: number, face: AiFace, confidence: number | null): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureFrameLabel !== 'function') return false;
  return (await mod.setProductCaptureFrameLabel(index, face, confidence)) === true;
}

function flow(): FlowModule | null {
  return native() ? requireOptionalNativeModule<FlowModule>('KeyifCapabilities') : null;
}

/** OC-12 §20.1: the confirmed template into the capture's header (manifest `templateId`); false without the function or when refused. */
export async function setGuidedTemplate(templateId: ProductCaptureTemplateId): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureTemplate !== 'function') return false;
  return (await mod.setProductCaptureTemplate(templateId)) === true;
}

/**
 * OC-14 template optional: the capture goes on without a template (the header's `templateNone`); false without the
 * function (an older native module: the manifest then stays only unconfirmed, and is not measured) or when refused.
 */
export async function setGuidedNoTemplate(): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureNoTemplate !== 'function') return false;
  return (await mod.setProductCaptureNoTemplate()) === true;
}

/**
 * OC-12 §20.2: ends the live capture as "Bitir" (`finished`), "Ara ver" (`paused`: the draft stays, as for the photo
 * route) or "Vazgeç" (`cancelled`) would; false without the function or when refused.
 */
export async function endGuidedCapture(kind: 'finished' | 'cancelled' | 'paused'): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.endProductCapture !== 'function') return false;
  return (await mod.endProductCapture(kind)) === true;
}

/** OC-12 §20.2: the sides labelled unseen in the manifest (`declaredUnseen`, with the form's own); false without the function. */
export async function setGuidedUnseen(sides: readonly ProductCaptureSide[]): Promise<boolean> {
  const mod = flow();
  if (typeof mod?.setProductCaptureUnseen !== 'function') return false;
  return (await mod.setProductCaptureUnseen([...sides])) === true;
}

/**
 * OC-12 §20.3: a stored still as the AI's input: the JPEG cropped to its product mask's box plus 10 %, turned upright and
 * 768 px on its long side, in the capture's folder until the capture ends. CLO row (c): a still without a (non-empty) mask
 * is refused with NO_MASK, never sent whole. Rejects UNSUPPORTED without the function, else with the host's code.
 */
export async function prepareGuidedAiImage(index: number): Promise<{ uri: string; width: number; height: number }> {
  const mod = flow();
  if (typeof mod?.prepareProductCaptureAiImage !== 'function') throw unsupportedError();
  const value = await mod.prepareProductCaptureAiImage(index);
  if (!isRecord(value) || typeof value.uri !== 'string' || !value.uri.startsWith('file://') || !Number.isInteger(value.width) || !Number.isInteger(value.height)) {
    throw Object.assign(new Error('CAPTURE_FAILED'), { code: 'CAPTURE_FAILED' });
  }
  return { uri: value.uri, width: value.width as number, height: value.height as number };
}

export async function setGuidedNotShot(targets: string[]): Promise<void> {
  const mod = native();
  if (!mod) throw unsupportedError();
  await mod.setProductCaptureNotShot(targets);
}

/** One still; rejects BUSY, NOT_READY, FULL, INVALID_ARGUMENT, STILL_ENCODE_FAILED, STILL_INVALID or STILL_WRITE_FAILED. */
export async function captureGuidedStill(request: { target: string; role: 'view' | 'closeup'; part: string | null; auto: boolean }): Promise<GuidedStill> {
  const mod = native();
  if (!mod) throw unsupportedError();
  const value = await mod.captureProductStill(request);
  if (!isRecord(value) || !Number.isInteger(value.index) || typeof value.target !== 'string' || (value.role !== 'view' && value.role !== 'closeup')) {
    throw Object.assign(new Error('CAPTURE_FAILED'), { code: 'CAPTURE_FAILED' });
  }
  const transform = Array.isArray(value.transform) && value.transform.length === 16 && value.transform.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? [...(value.transform as number[])] : null;
  return {
    index: value.index as number, target: value.target, role: value.role, highResolution: value.highResolution === true,
    depth: value.depth === true, mask: value.mask === true, sharpness: typeof value.sharpness === 'number' ? value.sharpness : 0,
    frameCount: Number.isInteger(value.frameCount) ? value.frameCount as number : 0,
    transform, maskMargin: typeof value.maskMargin === 'number' && Number.isFinite(value.maskMargin) ? value.maskMargin : null,
    measuredSize: sizeOf(value.measuredSize), turn: turnOf(value.turn),
  };
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
function turnOf(value: unknown): StillTurn | null {
  if (!isRecord(value) || ![value.yaw, value.shiftX, value.shiftZ, value.inliers].every(finite) || typeof value.accepted !== 'boolean'
    || !Number.isInteger(value.iterations)) return null;
  // Flow v3 review (finding 4): an ambiguous alignment is never accepted (the host never accepts one either).
  const ambiguous = value.ambiguous === true;
  return { yaw: value.yaw as number, shiftX: value.shiftX as number, shiftZ: value.shiftZ as number, rms: finite(value.rms) ? value.rms : null,
    inliers: value.inliers as number, iterations: value.iterations as number, accepted: value.accepted && !ambiguous,
    ...(finite(value.outline) ? { outline: value.outline } : {}), ...(typeof value.ambiguous === 'boolean' ? { ambiguous } : {}) };
}

function sizeOf(value: unknown): ProductCaptureSize | null {
  return isRecord(value) && [value.width, value.depth, value.height].every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
    ? { width: value.width as number, depth: value.depth as number, height: value.height as number } : null;
}

/** Subscribes to the live session; returns the unsubscribe. A choice without a valid id, or a size without one, is dropped. */
export function subscribeGuidedCapture(onSignals: (body: unknown) => void, onAction: (action: GuidedAction, detail?: GuidedActionDetail) => void): () => void {
  const mod = native();
  if (!mod) return () => {};
  const subscriptions = [
    mod.addListener('onProductCaptureSignals', onSignals),
    mod.addListener('onProductCaptureAction', (body) => {
      const action = isRecord(body) ? body.action : null;
      if (action === 'shutter' || action === 'notShot' || action === 'productPicked') onAction(action);
      else if (action === 'choice' && isRecord(body) && typeof body.id === 'string' && GUIDED_CHOICE_ID.test(body.id)) onAction('choice', { id: body.id });
      else if (action === 'sizeConfirmed' && isRecord(body)) {
        const size = sizeOf(body.size);
        if (size) onAction('sizeConfirmed', { size });
      }
    }),
  ];
  return () => { for (const s of subscriptions) s.remove(); };
}
