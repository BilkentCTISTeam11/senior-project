/**
 * OC-12 §23 replay gate (docs/tasks/capture/OC-12-device-test-5-design.md §4, §10 "Gate", §1): a still-level replay of a
 * real capture through the phone's own pure-TS capture logic: the GuidedController (guidedController.ts) with its coverage
 * (coverage.ts) and guidance (guidance.ts), driven through its public surface (`onSignals`, `onAction`, its deps) exactly
 * as the native host drives it. Nothing here re-implements the controller's bookkeeping (tried / dropped / novelty / the
 * AI's `next`): the gate measures the phone's code, not a copy of it.
 *
 * Per recorded still, in order: the signals at the still's recorded pose (camera position from its transform, the locked
 * box turned by the host's live turn, mask, light, sharpness) are ticked at 10 Hz until the controller fires the
 * auto-shutter or the window ends (then the still is "pressed", as the 20 s fallback or the vendor did); the still is
 * stored with its recorded alignment, and its recorded AI answer (face, confidence, parts; `next`/`blurred` are not in the
 * diagnostics) or failure is returned to the guidance call. After each still the report records the request asked next,
 * top/bottom credit, done, self-requests, shots per request and whether the novelty gate held the auto-shutter.
 *
 * Inputs are read by path at run time (the owner's capture never enters the repo). Outputs only under
 * <repo>/oc12-experiments-out/replay/<capture id>/. No network, no paid call.
 *
 * Run through jest (plain node cannot load the RN-flavoured TS cycle), from apps/mobile, with TMPDIR and the jest cache
 * inside the checkout:
 *   OC12_REPLAY_CAPTURE=<capture folder> OC12_REPLAY_DIAGNOSTICS=<diagnostics jsonl> TMPDIR=$PWD/ios/build-oc12/host-tmp/ \
 *     npx jest objectCaptureReplayRun --cacheDirectory=ios/build-oc12/host-tmp/jest-cache
 * (`objectCaptureReplayRun.test.ts` calls `main`; it is skipped without OC12_REPLAY_CAPTURE.)
 *
 * The stricter request criterion runs separately ("strict: fallback for every press"): each recorded press is replaced
 * by the controller's own 20 s fallback (the virtual clock advanced past TARGET_FALLBACK_MS), so every recorded still is
 * charged to the request current when it fires; the report gives per request the charged shots and the ask episodes.
 */
import type * as NodeChildProcess from 'node:child_process';
import type * as NodeCrypto from 'node:crypto';
import type * as NodeFs from 'node:fs';
import type * as NodePath from 'node:path';
import { CaptureAiError, type AiFace, type GuideAnswer, type GuideNext, type RecogniseAnswer } from '../src/objectCapture/captureAi';
import { angleDelta } from '../src/objectCapture/shotPlan';
import {
  coverage as coverageOf, poseFromPosition, poseFromTransform, requestStep, type CoverageRequest, type CoverageStill,
} from '../src/objectCapture/coverage';
import type { ProductCaptureSide, ProductCaptureTemplateId } from '../src/objectCapture/depthCapture';
import { guide, parseSignals, TARGET_FALLBACK_MS, type SignalBox, type TurnMode } from '../src/objectCapture/guidance';
import type { DiagnosticsValue, GuidedStill, StillTurn } from '../src/objectCapture/guidedCapture';
import * as controllerModule from '../src/objectCapture/guidedController';
import { GuidedController, turnedBox, type GuidedControllerDeps } from '../src/objectCapture/guidedController';

// MARK: - Input

export type ReplayAi =
  | { kind: 'answer'; face: AiFace; faceYawDeg: number; faceConfidence: number; partsSeen: string[]; reason: string | null }
  | { kind: 'error'; code: string; status: number }
  /** No call was made (NO_MASK): the controller decides that itself from the still's mask. */
  | { kind: 'none'; code: string };

export type ReplayTurn = { yaw: number; shiftX: number; shiftZ: number; accepted: boolean; ambiguous: boolean };

export type ReplayStill = {
  index: number;
  /** Milliseconds since the session's start line. */
  timeMs: number;
  recordedAuto: boolean;
  recordedTarget: string;
  /** The recorded build's request (the `step` of its last prompt line before the still); null when not logged. */
  recordedStep: string | null;
  transform: number[];
  /** The still's own product mask (the `still` line's `mask`). */
  mask: boolean;
  /** The live Vision mask's margin just before the still (null: unknown). */
  maskMargin: number | null;
  sharpness: number;
  ambientIntensity: number | null;
  exposureDurationS: number | null;
  /** The still's own alignment (yaw radians); null when the host logged none. */
  turn: (ReplayTurn & { inliers: number; outline: number | null; iterations: number; rms: number | null }) | null;
  /** The host's live turn just before the still (yaw radians); null before any. */
  liveTurn: ReplayTurn | null;
  ai: ReplayAi | null;
};

export type ReplayCapture = {
  captureId: string;
  box: SignalBox;
  againstWall: boolean;
  bottomVisible: boolean;
  templateId: ProductCaptureTemplateId;
  /** OC-14 template optional: the capture went on without a template (`templateId` is then the placeholder). */
  templateNone?: boolean;
  /** The vendor's start choice and the still index after which it was made (null: never chosen). */
  turnMode: TurnMode;
  modeChoiceAfter: number | null;
  recognise: Pick<RecogniseAnswer, 'template' | 'parts' | 'confidence' | 'faces'> | null;
  stills: ReplayStill[];
};

type Line = Record<string, unknown> & { event?: string; t?: string };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/**
 * The capture folder's manifest and the diagnostics lines of its session (the `start` line at or just after the
 * manifest's `createdAt` up to the next `start`). Throws when the session's still lines do not match the manifest's frames.
 */
export function parseCapture(manifestJson: string, diagnosticsJsonl: string): ReplayCapture {
  // A device manifest read as loose JSON: every field used below is checked or defaulted where it is read.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Loose = Record<string, any>;
  const manifest = JSON.parse(manifestJson) as Loose;
  const frames = (manifest.frames ?? []) as Loose[];
  const all: Line[] = diagnosticsJsonl.split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { return [JSON.parse(l) as Line]; } catch { return []; }
  });
  const created = Date.parse(manifest.createdAt);
  const startAt = all.findIndex((l) => l.event === 'start' && typeof l.t === 'string' && Date.parse(l.t) >= created - 5000);
  if (startAt < 0) throw new Error('no diagnostics start line at or after the manifest createdAt');
  const nextStart = all.findIndex((l, i) => i > startAt && l.event === 'start');
  const session = all.slice(startAt, nextStart < 0 ? undefined : nextStart);
  const t0 = Date.parse(session[0]!.t!);
  const ms = (l: Line) => Date.parse(l.t!) - t0;
  const stillLines = session.map((l, i) => ({ l, i })).filter(({ l }) => l.event === 'still' && l.outcome === 'stored');
  if (stillLines.length !== frames.length) throw new Error(`session has ${stillLines.length} stored stills, manifest ${frames.length} frames`);
  const b = manifest.box;
  const box: SignalBox = { centre: [b.centre[0], b.centre[1], b.centre[2]], size: { ...b.size }, yaw: b.yaw, floorY: b.floorY, source: 'confirmed' };
  let lastLive: ReplayTurn | null = null;
  let cursor = 0;
  const stills: ReplayStill[] = stillLines.map(({ l, i }, k) => {
    const frame = frames[k]!;
    const frameIndex = (num(l.frameCount) ?? k + 1) - 1;
    if (frameIndex !== k || frame.index !== k) throw new Error(`still ${k}: frameCount ${String(l.frameCount)}, manifest index ${String(frame.index)}`);
    // The live state just before the still: the last turnLive, vision and prompt lines.
    let margin: number | null = null;
    let step: string | null = null;
    for (; cursor < i; cursor += 1) {
      const e = session[cursor]!;
      if (e.event === 'turnLive' && num(e.yaw) !== null) {
        const [sx, sz] = typeof e.shift === 'string' ? e.shift.split(',').map(Number) : [0, 0];
        lastLive = { yaw: rad(e.yaw as number), shiftX: sx ?? 0, shiftZ: sz ?? 0, accepted: e.accepted === true, ambiguous: e.ambiguous === true };
      }
    }
    for (let j = i - 1; j >= 0 && (margin === null || step === null); j -= 1) {
      const e = session[j]!;
      if (margin === null && e.event === 'vision' && num(e.maskMargin) !== null) margin = e.maskMargin as number;
      if (step === null && e.event === 'prompt' && typeof e.step === 'string') step = e.step;
    }
    const end = stillLines[k + 1]?.i ?? session.length;
    const aiLine = session.slice(i + 1, end).find((e) => e.event === 'ai' && e.kind === 'guide');
    let ai: ReplayAi | null = null;
    if (aiLine) {
      if (aiLine.ok === true) {
        ai = { kind: 'answer', face: (aiLine.face as AiFace) ?? 'unknown', faceYawDeg: num(aiLine.faceYaw) ?? 0, faceConfidence: num(aiLine.faceConfidence) ?? 0,
          partsSeen: typeof aiLine.parts === 'string' && aiLine.parts ? aiLine.parts.split(',') : [], reason: typeof aiLine.aiReason === 'string' ? aiLine.aiReason : null };
      } else if (aiLine.code === 'NO_MASK') ai = { kind: 'none', code: 'NO_MASK' };
      else ai = { kind: 'error', code: String(aiLine.code ?? 'UNKNOWN'), status: num(aiLine.status) ?? 0 };
    }
    const shift = Array.isArray(frame.productShift) ? frame.productShift as number[] : [0, 0];
    const turn = typeof l.turnAccepted === 'boolean' && num(l.turnYaw) !== null
      ? { yaw: rad(l.turnYaw as number), shiftX: shift[0] ?? 0, shiftZ: shift[1] ?? 0, accepted: l.turnAccepted, ambiguous: l.turnAmbiguous === true,
        inliers: num(l.turnInliers) ?? 0, outline: num(l.turnOutline), iterations: num(l.turnIterations) ?? 0, rms: num(l.turnRms) }
      : null;
    return {
      index: k, timeMs: ms(l), recordedAuto: l.auto === true, recordedTarget: String(l.target ?? frame.target ?? ''), recordedStep: step,
      transform: frame.transform as number[], mask: l.mask === true, maskMargin: margin, sharpness: num(l.sharpness) ?? num(frame.sharpness) ?? 0,
      ambientIntensity: num(frame.light?.ambientIntensity), exposureDurationS: num(frame.exposure?.durationS), turn, liveTurn: lastLive, ai,
    };
  });
  // The start choice: the host's turnMode line (the vendor's pick) and how many stills were stored before it.
  const modeLine = session.find((l) => l.event === 'turnMode' && typeof l.turnMode === 'string');
  const turnMode = (modeLine?.turnMode as TurnMode | undefined) ?? (manifest.captureMode as TurnMode | undefined) ?? 'both';
  const modeChoiceAfter = modeLine ? (num(modeLine.frameCount) ?? 1) - 1 : null;
  const rec = session.find((l) => l.event === 'ai' && l.kind === 'recognise' && l.ok === true);
  const recognise = rec ? {
    template: rec.template as RecogniseAnswer['template'], parts: String(rec.parts ?? '').split(',').filter(Boolean) as RecogniseAnswer['parts'],
    confidence: num(rec.confidence) ?? 0,
    faces: String(rec.faces ?? '').split(',').filter(Boolean).map((face, i) => ({
      face: face as AiFace, faceYawDeg: 0, faceConfidence: Number(String(rec.faceConfidences ?? '').split(',')[i] ?? 0),
    })),
  } : null;
  return { captureId: String(manifest.captureId), box, againstWall: manifest.againstWall === true, bottomVisible: manifest.bottomVisible === true,
    templateId: manifest.templateId as ProductCaptureTemplateId, ...(manifest.templateNone === true ? { templateNone: true } : {}), turnMode,
    modeChoiceAfter, recognise, stills };
}

// MARK: - Truth (t5 only)

/**
 * OC-12 §1: the chair's own turn per still (degrees, 0-based still index), **derived from the depth** (backrest centroid →
 * seat centroid) by the LiDAR specialist: not from the AI, not from the phone's tracker. Stills 12, 14, 16, 17 and 18 have
 * no truth. 5–10 are "~180". Device test 5 only (capture 88414af5-…).
 */
export const T5_CAPTURE_ID = '88414af5-0046-4653-93b6-6f3b8ebb5130';
export const T5_TRUTH_TURN_DEG: Readonly<Record<number, number>> = {
  0: 1, 1: 98, 2: -99, 3: 177, 4: 174, 5: 180, 6: 180, 7: 180, 8: 180, 9: 180, 10: 180, 11: 84, 13: 64, 15: -2, 19: -65, 20: 80,
};

// MARK: - Replay

export type StillRow = {
  index: number;
  /** 'controller': the still went through the controller; 'pure': the controller had ended, coverage() alone. */
  source: 'controller' | 'pure';
  recordedAuto: boolean;
  recordedStep: string | null;
  /** The request the still was shot for in the replay and how it fired. */
  shotFor: string | null;
  fired: 'auto' | 'press' | 'fallback' | 'none';
  /** The pose filled the request (`press_shutter` shown) but the novelty gate held the auto-shutter. */
  noveltyBlocked: boolean;
  /** The last guidance prompt before the still fired. */
  promptBeforeFire: string | null;
  /** P1b simulation: the truth (depth), the modelled host yaw, the error and whether the modelled host accepted it. */
  p1b?: { truth: number | null; yaw: number; error: number | null; accepted: boolean; tapped: boolean; question: string | null };
  /** The live azimuth was known at the still (turn mode with the live turn lost: unknown, and the novelty gate cannot tell). */
  liveAzimuthKnown: boolean;
  label: string;
  aiFace: string | null;
  requestAfter: string | null;
  whyAfter: string | null;
  phaseAfter: string;
  sidesSeen: ProductCaptureSide[];
  missingSides: ProductCaptureSide[];
  dropped: string[] | null;
  done: boolean;
  topCredited: boolean;
  bottomCredited: boolean;
  /** The request after this still names a side this still is labelled with. */
  selfRequest: boolean;
  /** Pure coverage (all stills, no drops) for comparison: top / bottom credited. */
  pureTop: boolean;
  pureBottom: boolean;
  /** The coverage functions alone over the stills so far (no drops): done. */
  pureDone: boolean;
};

export type Criterion = { id: string; text: string; pass: boolean | null; value: string };

export type P1bResult = {
  available: boolean;
  /** What was looked for and what was found. */
  detection: string;
  /** Tap-only model from the truth (the native ±20° refinement is not replayable in TS). */
  model: { index: number; truth: number; tap: number; assumed: number; residual: number }[];
  acceptedOver15: number | null;
};

export type ReplayReport = {
  captureId: string;
  aiNext: 'none' | 'reason';
  rows: StillRow[];
  shotsPerRequest: Record<string, number>;
  /** Of those, the stills whose pose filled the request's target (the pose gates of `guide`, no fallback waiver). */
  onTargetPerRequest: Record<string, number>;
  askEpisodes: Record<string, number>;
  doneAt: number | null;
  endedAt: number | null;
  endReason: string | null;
  selfRequests: number[];
  noveltyBlocked: number[];
  pressed: number[];
  /** The stills the controller's own 20 s fallback fired (the strict run advances the clock for them). */
  fallback: number[];
  strict: boolean;
  recordedShotsPerStep: Record<string, number>;
  p1b: P1bResult;
  criteria: Criterion[];
  limits: string[];
};

export type ReplayOptions = {
  /** The AI's `next` is not in the diagnostics: none (default), or inferred from its logged reason (a sensitivity run). */
  aiNext?: 'none' | 'reason';
  truth?: Readonly<Record<number, number>> | null;
  /** Gate bounds (0-based still index for top/bottom; still counts for done). */
  topBy?: number; bottomBy?: number; doneWithin?: number; maxAsks?: number;
  /**
   * P1b: simulate the vendor's "Çevirdim" taps from `truth` (only when the controller has the P1b API). The host tracker is
   * modelled tap-only: its yaw is the taps' sum (no native ±20° refinement: Swift ICP is not replayable), the still accepted
   * when the truth lies within ±20° of it, refused otherwise and for stills without truth.
   */
  p1b?: boolean;
  /** The stricter request criterion: a still the auto-shutter does not take is left to the 20 s fallback, never pressed. */
  strict?: boolean;
};

const TICK_MS = 100;
/** The stored pause (800 ms) and the hold (600 ms) with margin: the window in which the auto-shutter may fire. */
const FIRE_WINDOW_MS = 2600;

const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const key = (request: CoverageRequest | null): string | null => {
  if (!request) return null;
  if ('side' in request) return request.side;
  if ('part' in request) return `part:${request.part}`;
  return request.opening;
};

/** The aim (degrees) of a camera transform at a point: the direction's angles off the optical axis. */
function aimOf(transform: readonly number[], centre: readonly number[]): { pitch: number; yaw: number } {
  const v = [centre[0]! - transform[12]!, centre[1]! - transform[13]!, centre[2]! - transform[14]!];
  const dot = (o: number) => v[0]! * transform[o]! + v[1]! * transform[o + 1]! + v[2]! * transform[o + 2]!;
  const x = dot(0), y = dot(4), z = -dot(8);
  return { pitch: deg(Math.atan2(y, z)), yaw: deg(Math.atan2(x, z)) };
}

/** A logged reason's next (sensitivity run only): the side it says is missing. */
export function nextFromReason(reason: string | null): GuideNext | null {
  if (!reason) return null;
  const r = reason.toLowerCase();
  if (/underside|bottom|from below/.test(r)) return { side: 'bottom' };
  if (/\btop\b/.test(r)) return { side: 'top' };
  for (const side of ['right', 'left', 'back', 'front'] as const) if (new RegExp(`\\b${side}\\b`).test(r)) return { side };
  return null;
}

/**
 * P1b feature detection through the controller module's public contract (never guessed names): the "Çevirdim" choice
 * (`turned`), the "Ne kadar çevirdin?" answers (`TURN_ANSWERS`, choices `turnfix:<answer>`) and the deps' `setTurned`.
 */
export function detectP1b(): { available: boolean; detection: string } {
  const mod = controllerModule as unknown as Record<string, unknown>;
  const answers = Array.isArray(mod.TURN_ANSWERS) ? (mod.TURN_ANSWERS as string[]) : null;
  const found = ['TURN_ANSWERS', 'QUARTER_TURN_YAW', 'quarterTurn', 'SIDE_YAW'].filter((name) => name in mod);
  return answers && 'QUARTER_TURN_YAW' in mod
    ? { available: true, detection: `guidedController exports ${found.join(', ')}; answers ${answers.join('/')}; taps via choice "turned", deps.setTurned` }
    : { available: false, detection: `guidedController exports none of TURN_ANSWERS / QUARTER_TURN_YAW (found: ${found.join(', ') || 'none'})` };
}

/** P1b tap-only model: the vendor taps the quarter turn nearest the true change; the residual is what the tracker must refine. */
export function p1bTapModel(truth: Readonly<Record<number, number>>): P1bResult['model'] {
  const indices = Object.keys(truth).map(Number).sort((a, b) => a - b);
  let assumed = 0;
  return indices.map((index, i) => {
    const t = truth[index]!;
    const tap = i === 0 ? 0 : Math.round(angleDelta(t, assumed) / 90) * 90;
    assumed = angleDelta(assumed + tap, 0);
    return { index, truth: t, tap, assumed, residual: Math.round(angleDelta(t, assumed) * 10) / 10 };
  });
}

export async function replay(capture: ReplayCapture, options: ReplayOptions = {}): Promise<ReplayReport> {
  const aiNextMode = options.aiNext ?? 'none';
  const topBy = options.topBy ?? 11, bottomBy = options.bottomBy ?? 12, doneWithin = options.doneWithin ?? 12, maxAsks = options.maxAsks ?? 2;
  let now = 0;
  let current: ReplayStill | null = null;
  // Set per still in the loop below (and by the capture / log deps).
  let fired: { auto: boolean; request: string | null; requestValue: CoverageRequest; confirmed: boolean } | null;
  let lastPrompt: string | null = null;
  let pressShown: boolean;
  let ended = false;
  let lastChoices: string[] = [];
  const byIndex = new Map(capture.stills.map((s) => [s.index, s]));
  const recogniseAnswer: RecogniseAnswer | null = capture.recognise
    ? { product: 'product', reason: '', ...capture.recognise, parts: [...capture.recognise.parts], faces: capture.recognise.faces.map((f) => ({ ...f })) } : null;
  // eslint-disable-next-line prefer-const
  let controller: GuidedController;
  const deps: GuidedControllerDeps = {
    t: (k, o) => (k === 'objectCapture.guided.why.locale' ? 'tr' : o ? `${k}${JSON.stringify(o)}` : k),
    setLine: (_line, _progress, _enabled, choices) => { lastChoices = choices.map((c) => c.id); },
    setNotShot: async () => undefined,
    capture: (request) => {
      fired = { auto: request.auto, request: key(controller.currentRequest), requestValue: controller.currentRequest, confirmed: controller.template.decided };
      const s = current!;
      const result: Partial<GuidedStill> = {
        index: s.index, target: request.target, role: 'view', highResolution: true, depth: true, mask: s.mask, sharpness: s.sharpness, frameCount: s.index + 1,
        transform: [...s.transform], maskMargin: null, measuredSize: null,
        turn: s.turn ? { yaw: s.turn.yaw, shiftX: s.turn.shiftX, shiftZ: s.turn.shiftZ, rms: s.turn.rms, inliers: s.turn.inliers, iterations: s.turn.iterations,
          accepted: s.turn.accepted, ambiguous: s.turn.ambiguous, ...(s.turn.outline !== null ? { outline: s.turn.outline } : {}) } as StillTurn : null,
      };
      return Promise.resolve(result);
    },
    now: () => now,
    hints: {},
    declared: null,
    log: (fields: Record<string, DiagnosticsValue>) => {
      if (fields.event === 'prompt' && typeof fields.prompt === 'string') {
        lastPrompt = fields.prompt;
        if (fields.prompt === 'press_shutter') pressShown = true;
      }
    },
    setTemplate: async () => true,
    setUnseen: async () => true,
    end: async () => { ended = true; return true; },
    aiImage: async (index) => ({ uri: `replay:${index}` }),
    setTurnMode: async () => true,
    setFrameLabel: async () => true,
    recognise: async () => {
      if (!recogniseAnswer) throw new CaptureAiError('AI_UNAVAILABLE', 503);
      return { answer: recogniseAnswer, usd: 0, ms: 0 };
    },
    guideAi: async (image) => {
      const s = byIndex.get(Number(image.uri.split(':')[1]));
      const ai = s?.ai ?? null;
      if (!ai || ai.kind === 'none') throw new CaptureAiError('NO_MASK', 0);
      if (ai.kind === 'error') throw new CaptureAiError(ai.code, ai.status);
      const answer: GuideAnswer = { blurred: false, partsSeen: ai.partsSeen as GuideAnswer['partsSeen'], face: ai.face, faceYawDeg: ai.faceYawDeg,
        faceConfidence: ai.faceConfidence, reason: ai.reason, next: aiNextMode === 'reason' ? nextFromReason(ai.reason) : null };
      return { answer, usd: 0, ms: 0 };
    },
  };
  // P1b: the modelled host tracker's yaw (radians, the tracker's sign) and the yaw the last tap was added to.
  let hostYaw = 0, tapBase = 0;
  Object.assign(deps, {
    setTurned: async (delta: number, replace: boolean) => {
      if (replace) hostYaw = Math.atan2(Math.sin(tapBase + delta), Math.cos(tapBase + delta));
      else { tapBase = hostYaw; hostYaw = Math.atan2(Math.sin(hostYaw + delta), Math.cos(hostYaw + delta)); }
      return true;
    },
  });
  const requiredAtStart = 4 + (capture.againstWall ? 0 : 1) + (capture.bottomVisible ? 1 : 0);
  controller = new GuidedController({ templateId: capture.templateId, templateConfirmed: false, againstWall: capture.againstWall, bottomVisible: capture.bottomVisible }, deps);
  const p1b = detectP1b();
  const simulate = options.p1b === true && p1b.available && options.truth != null;

  let lastTruth: number | null = null;
  let lastAccepted: ReplayTurn = { yaw: 0, shiftX: 0, shiftZ: 0, accepted: true, ambiguous: false };
  let hostMode: TurnMode = 'both';
  const signalsAt = (s: ReplayStill) => {
    const live = s.liveTurn;
    if (live && live.accepted) lastAccepted = live;
    const turn = live ? { yaw: live.accepted ? live.yaw : lastAccepted.yaw, shiftX: live.accepted ? live.shiftX : lastAccepted.shiftX,
      shiftZ: live.accepted ? live.shiftZ : lastAccepted.shiftZ, lost: !live.accepted, reference: false, ...(live.ambiguous ? { ambiguous: true } : {}) }
      : { yaw: 0, shiftX: 0, shiftZ: 0, lost: false, reference: true };
    const box = turnedBox(capture.box, turn);
    const camera = [s.transform[12]!, s.transform[13]!, s.transform[14]!];
    return {
      tracking: 'normal', trackingReason: null, angularRate: 2, ambientIntensity: s.ambientIntensity, colorTemperature: null,
      exposureDurationS: s.exposureDurationS, exposureOffsetEV: null, floorFound: true, productPicked: true, capturing: false, frameCount: s.index,
      box: { ...box, size: { ...box.size } }, liveBox: null, camera, measure: 'confirmed', measuredSize: null, segment: 0, turnMode: hostMode, turn,
      turnGeneration: 0, pose: null, aim: aimOf(s.transform, box.centre), maskCoverage: s.mask ? 0.1 : null,
      maskMargin: s.mask ? (s.maskMargin ?? 0.1) : null, maskAgeS: s.mask ? 0.1 : null, sharpness: s.sharpness, declaredDifference: null, timestamp: now / 1000,
    };
  };

  // Pure coverage over all stills (no drops): the phone's labels from the recorded alignments and AI faces.
  const pureStills: CoverageStill[] = [];
  let pureAccepted: { yaw: number; shiftX: number; shiftZ: number } | null = null;
  const pureStill = (s: ReplayStill): CoverageStill => {
    const t = s.turn ?? (s.liveTurn ? { ...s.liveTurn } : null);
    const known = !t || (t.accepted && !t.ambiguous);
    if (t && known) pureAccepted = t;
    const pose = poseFromTransform(s.transform, turnedBox(capture.box, known ? t : pureAccepted));
    const recognised = s.index < 2 ? capture.recognise?.faces[s.index] : undefined;
    const aiFace = recognised ? { face: recognised.face, confidence: recognised.faceConfidence }
      : s.ai?.kind === 'answer' ? { face: s.ai.face, confidence: s.ai.faceConfidence } : null;
    return { index: s.index, role: 'view', sharpness: s.sharpness, maskInside: s.mask, pose, measuredSize: null, azimuthKnown: known, aiFace,
      ai: s.ai?.kind === 'answer' ? { blurred: false, partsSeen: s.ai.partsSeen } : null };
  };
  // OC-14 template optional: a capture without a template has no template's part sides (never the placeholder's).
  const none = capture.templateNone === true || capture.recognise?.template === 'none';
  const pureOptions = { againstWall: capture.againstWall, bottomVisible: capture.bottomVisible, sizeConfirmed: true, templateId: none ? null : capture.templateId,
    parts: capture.recognise?.parts ?? [] };

  const privateList = (name: string): string[] | null => {
    const v = (controller as unknown as Record<string, unknown>)[name];
    return Array.isArray(v) ? (v as CoverageRequest[]).map((r) => key(r)!) : null;
  };

  const rows: StillRow[] = [];
  const shotsPerRequest: Record<string, number> = {};
  const onTargetPerRequest: Record<string, number> = {};
  /** Whether the still's pose fills a request's target, as the guidance's pose gates judge it. */
  const onTarget = (request: CoverageRequest, s: ReplayStill): boolean => {
    const raw = signalsAt(s);
    const parsed = parseSignals(raw);
    if (!parsed || !parsed.box) return false;
    const pose = poseFromPosition(raw.camera, parsed.box);
    const g = guide(requestStep(request), { ...parsed, pose }, true, { azimuthKnown: hostMode === 'walk' || !raw.turn.lost });
    return g.gates.distance && g.gates.azimuth && g.gates.elevation;
  };
  const askEpisodes: Record<string, number> = {};
  let lastAsked: string | null = null;
  let doneAt: number | null = null, endedAt: number | null = null, endReason: string | null = null;
  const noteAsk = () => {
    const k = controller.phase === 'shooting' && controller.template.decided ? key(controller.currentRequest) : null;
    if (k && k !== lastAsked) askEpisodes[k] = (askEpisodes[k] ?? 0) + 1;
    lastAsked = k;
  };

  for (const s of capture.stills) {
    pureStills.push(pureStill(s));
    const pure = coverageOf(pureStills, pureOptions);
    const running = controller.phase === 'shooting' && !ended;
    if (!running) {
      const cov = controller.coverage;
      rows.push({ index: s.index, source: 'pure', recordedAuto: s.recordedAuto, recordedStep: s.recordedStep, shotFor: null, fired: 'none', noveltyBlocked: false,
        promptBeforeFire: null, liveAzimuthKnown: false, label: 'n/a', aiFace: s.ai?.kind === 'answer' ? s.ai.face : null, requestAfter: null, whyAfter: null, phaseAfter: controller.phase,
        sidesSeen: cov.sidesSeen, missingSides: cov.missingSides, dropped: privateList('dropped'), done: cov.done,
        // The gate counts the controller's credit only: after it ended nothing more is credited (the pure columns show what
        // the coverage functions alone would credit).
        topCredited: cov.sidesSeen.includes('top'), bottomCredited: cov.sidesSeen.includes('bottom'),
        selfRequest: false, pureTop: pure.sidesSeen.includes('top'), pureBottom: pure.sidesSeen.includes('bottom'), pureDone: pure.done });
      continue;
    }
    // P1b: the vendor turned the product before this still (the depth truth moved by 45° or more): "Çevirdim" when the
    // phone asks for a turn; then the still's alignment is the modelled host's.
    let sim: StillRow['p1b'] | undefined;
    let fed = s;
    if (simulate) {
      const truthNow = options.truth![s.index] ?? null;
      let tapped = false;
      if (truthNow !== null && lastTruth !== null && Math.abs(angleDelta(truthNow, lastTruth)) >= 45) {
        controller.onSignals(signalsAt(s)); await flush();
        if (lastChoices.includes('turned')) { controller.onAction('choice', { id: 'turned' }); await flush(); tapped = true; }
      }
      if (truthNow !== null) lastTruth = truthNow;
      const yawDeg = deg(hostYaw);
      const error = truthNow === null ? null : Math.round(angleDelta(truthNow, yawDeg) * 10) / 10;
      const accepted = error !== null && Math.abs(error) <= 20;
      const turn = { yaw: hostYaw, shiftX: 0, shiftZ: 0, accepted, ambiguous: false };
      fed = { ...s, turn: { ...turn, inliers: accepted ? 0.9 : 0.3, outline: accepted ? 0.85 : 0.3, iterations: 10, rms: 0.01 }, liveTurn: turn };
      sim = { truth: truthNow, yaw: Math.round(yawDeg * 10) / 10, error, accepted, tapped, question: null };
    }
    current = fed;
    fired = null;
    pressShown = false;
    now = Math.max(now + TICK_MS, s.timeMs - FIRE_WINDOW_MS);
    const until = now + FIRE_WINDOW_MS;
    let promptBeforeFire: string | null = null;
    while (now <= until && fired === null) {
      controller.onSignals(signalsAt(fed));
      if (fired === null) promptBeforeFire = lastPrompt;
      await flush();
      now += TICK_MS;
    }
    const noveltyBlocked = fired === null && pressShown;
    // Review M8: the live azimuth as fed (the P1b simulation replaces the recorded live turn).
    const liveAzimuthKnown = hostMode === 'walk' || !fed.liveTurn || fed.liveTurn.accepted;
    let viaFallback = false;
    if (fired === null && options.strict) {
      // The strict criterion: the virtual clock runs past the 20 s fallback at the still's pose (the controller fires it).
      const fallbackUntil = now + TARGET_FALLBACK_MS + 2 * FIRE_WINDOW_MS;
      while (now <= fallbackUntil && fired === null && controller.phase === 'shooting') {
        controller.onSignals(signalsAt(fed));
        await flush();
        now += TICK_MS;
      }
      viaFallback = fired !== null;
    }
    if (fired === null) { controller.onAction('shutter'); await flush(); }
    const shot = fired as { auto: boolean; request: string | null; requestValue: CoverageRequest; confirmed: boolean } | null;
    if (shot && shot.confirmed && shot.request && shot.requestValue) {
      shotsPerRequest[shot.request] = (shotsPerRequest[shot.request] ?? 0) + 1;
      if (shot.auto || onTarget(shot.requestValue, fed)) onTargetPerRequest[shot.request] = (onTargetPerRequest[shot.request] ?? 0) + 1;
    }
    await flush();
    // The vendor's start choice, then the name call's proposal ("Onayla"), as recorded.
    if (capture.modeChoiceAfter === s.index) { controller.onAction('choice', { id: `mode:${capture.turnMode}` }); hostMode = capture.turnMode; }
    if (controller.phase === 'recognising') await flush();
    if (controller.phase === 'proposal') controller.onAction('choice', { id: 'confirm' });
    // OC-14 template optional: a capture without a template takes "Başka bir ürün", never the placeholder.
    else if (controller.phase === 'choosing') controller.onAction('choice', { id: `template:${none ? 'none' : capture.templateId}` });
    await flush();
    // One signal after the answers so the controller's state is settled (an expired guide, a late label).
    now += TICK_MS;
    if (controller.phase === 'shooting') { controller.onSignals(signalsAt(fed)); await flush(); }
    // P1b: "Ne kadar çevirdin?" (the still's face disagreed with the tap): the vendor answers from the truth.
    if (sim && lastChoices.some((id) => id.startsWith('turnfix:'))) {
      const truthNow = sim.truth;
      const change = truthNow === null ? 0 : angleDelta(truthNow, deg(tapBase));
      const answers: [string, number][] = [['none', 0], ['quarter_right', 90], ['quarter_left', -90], ['half', 180]];
      const best = answers.sort((x, y) => Math.abs(angleDelta(change, x[1])) - Math.abs(angleDelta(change, y[1])))[0]![0];
      controller.onAction('choice', { id: `turnfix:${best}` }); await flush();
      sim.question = best;
      controller.onSignals(signalsAt(fed)); await flush();
    }
    noteAsk();
    const cov = controller.coverage;
    const label = controller.labels.find((l) => l.index === s.index)?.label;
    const request = controller.phase === 'shooting' ? controller.currentRequest : null;
    const requestKey = key(request);
    const why = request ? controller.why(requestStep(request)).code : null;
    const selfRequest = !!request && 'side' in request && !!label && label.face === request.side && controller.template.decided;
    if (doneAt === null && cov.done && controller.template.decided) doneAt = s.index;
    if (endedAt === null && (controller.phase === 'finishing' || controller.phase === 'ended')) {
      endedAt = s.index;
      endReason = cov.done ? (cov.requiredSides.length < requiredAtStart ? 'stop rule, with required sides dropped' : 'done') : cov.capped ? 'capped' : 'nothing left to ask (all missing dropped)';
    }
    rows.push({
      index: s.index, source: 'controller', recordedAuto: s.recordedAuto, recordedStep: s.recordedStep, shotFor: shot?.request ?? null,
      fired: shot ? (viaFallback ? 'fallback' : shot.auto ? 'auto' : 'press') : 'none', noveltyBlocked, promptBeforeFire, liveAzimuthKnown,
      label: label ? `${label.face}${label.confidence !== null ? `@${label.confidence}` : ''}(${label.source})` : 'none',
      aiFace: s.ai?.kind === 'answer' ? `${s.ai.face}@${s.ai.faceConfidence}` : s.ai ? s.ai.code : null,
      requestAfter: requestKey, whyAfter: why, phaseAfter: controller.phase, sidesSeen: cov.sidesSeen, missingSides: cov.missingSides,
      dropped: privateList('dropped'), done: cov.done, topCredited: cov.sidesSeen.includes('top'), bottomCredited: cov.sidesSeen.includes('bottom'),
      selfRequest, pureTop: pure.sidesSeen.includes('top'), pureBottom: pure.sidesSeen.includes('bottom'), pureDone: pure.done, ...(sim ? { p1b: sim } : {}),
    });
  }

  // The recorded build's shots per request (the `step` of the prompt line before each still), past the opening.
  const recordedShotsPerStep: Record<string, number> = {};
  for (const s of capture.stills.slice(2)) if (s.recordedStep) recordedShotsPerStep[s.recordedStep] = (recordedShotsPerStep[s.recordedStep] ?? 0) + 1;

  const firstIndex = (pred: (r: StillRow) => boolean) => rows.find(pred)?.index ?? null;
  const topAt = firstIndex((r) => r.topCredited), bottomAt = firstIndex((r) => r.bottomCredited);
  const pureTopAt = firstIndex((r) => r.pureTop), pureBottomAt = firstIndex((r) => r.pureBottom), pureDoneAt = firstIndex((r) => r.pureDone);
  const droppedAt = (side: string) => firstIndex((r) => (r.dropped ?? []).includes(side));
  const maxShots = Math.max(0, ...Object.values(shotsPerRequest));
  const selfRequests = rows.filter((r) => r.selfRequest).map((r) => r.index);
  const droppedAtDone = doneAt !== null ? rows.find((r) => r.index === doneAt)?.dropped ?? [] : [];
  const droppedSidesAtDone = droppedAtDone.filter((d) => !d.startsWith('part:'));
  const truth = options.truth ?? null;
  const model = truth ? p1bTapModel(truth) : [];
  const p1bResult: P1bResult = { available: p1b.available, detection: p1b.detection, model, acceptedOver15: null };
  const endedNote = endedAt !== null ? `; controller ended at still ${endedAt} (${endReason})` : '';
  const sideValue = (side: 'top' | 'bottom', at: number | null, pureAt: number | null) => {
    const d = droppedAt(side);
    return `${at === null ? 'never credited by the controller' : `credited at still ${at}`}${d !== null ? `; dropped at still ${d}` : ''}${endedNote}; `
      + `coverage functions alone (all stills, no drops): ${pureAt === null ? 'never' : `still ${pureAt}`}`;
  };
  const p1bOver15 = () => rows.filter((r) => r.p1b?.accepted && r.p1b.error !== null && Math.abs(r.p1b.error) > 15).map((r) => r.index);
  const p1bValue = () => {
    const sims = rows.filter((r) => r.p1b);
    const withTruth = sims.filter((r) => r.p1b!.truth !== null);
    const within10 = withTruth.filter((r) => r.p1b!.accepted && Math.abs(r.p1b!.error!) <= 10).length;
    const over = p1bOver15();
    return `accepted with error > 15°: ${over.length ? `stills ${over.join(', ')}` : '0'}; resolved within 10°: ${within10} of ${withTruth.length} truth stills fed`
      + ` (§4: ≥ 12 of 16); taps: ${sims.filter((r) => r.p1b!.tapped).map((r) => r.index).join(', ') || 'none'}; questions: ${sims.filter((r) => r.p1b!.question).map((r) => `${r.index}→${r.p1b!.question}`).join(', ') || 'none'}`;
  };
  const criteria: Criterion[] = [
    { id: 'top', text: `top credited by still ${topBy} (0-based)`, pass: topAt !== null && topAt <= topBy, value: sideValue('top', topAt, pureTopAt) },
    { id: 'bottom', text: `bottom credited by still ${bottomBy} (0-based)`, pass: !capture.bottomVisible || (bottomAt !== null && bottomAt <= bottomBy),
      value: !capture.bottomVisible ? 'not required' : sideValue('bottom', bottomAt, pureBottomAt) },
    { id: 'asks', text: `no request asked more than ${maxAsks}x (stills shot per request, past the opening)`, pass: maxShots <= maxAsks,
      value: `max ${maxShots}: ${Object.entries(shotsPerRequest).map(([k, v]) => `${k}×${v}`).join(', ')}; of them on the request's target (auto, or the pose gates held): `
        + `${Object.entries(shotsPerRequest).map(([k]) => `${k}×${onTargetPerRequest[k] ?? 0}`).join(', ')}` },
    // "Done" by dropping a required side is not done: the side was never seen (the server estimates it).
    { id: 'done', text: `done within ${doneWithin} stills (no required side dropped)`, pass: doneAt !== null && doneAt + 1 <= doneWithin && droppedSidesAtDone.length === 0,
      value: doneAt === null ? `not done${endedNote}`
        : `stop rule held after ${doneAt + 1} stills (index ${doneAt})${droppedSidesAtDone.length ? ` only because ${droppedSidesAtDone.join(', ')} were dropped (never seen)` : ''}` },
    // Owner decision 2026-11-29 (the fair still-level gate, design §11): (a) per request, the stills the controller itself charged
    // (auto, or on its target) at most 2 and its ask episodes at most 2; (b) done at the first still at which the coverage of the
    // stills so far is done with no drops. The absolute 12-still bound and the real P1b measurement move to the P2.5 recorder replay.
    { id: 'fairAsks', text: `fair (a): per request, controller-charged stills ≤ ${maxAsks} and ask episodes ≤ ${maxAsks}`,
      pass: Object.values(onTargetPerRequest).every((n) => n <= maxAsks) && Object.values(askEpisodes).every((n) => n <= maxAsks),
      value: `charged: ${Object.entries(onTargetPerRequest).map(([k, v]) => `${k}×${v}`).join(', ') || 'none'}; ask episodes: `
        + `${Object.entries(askEpisodes).map(([k, v]) => `${k}×${v}`).join(', ') || 'none'}` },
    { id: 'fairDone', text: 'fair (b): done at the first still whose coverage so far is done with no drops',
      pass: doneAt !== null && doneAt === pureDoneAt && droppedSidesAtDone.length === 0,
      value: `controller done at ${doneAt === null ? 'never' : `still ${doneAt}`}; coverage so far done (no drops) first at `
        + `${pureDoneAt === null ? 'never' : `still ${pureDoneAt}`}${droppedSidesAtDone.length ? `; dropped at done: ${droppedSidesAtDone.join(', ')}` : ''}` },
    { id: 'self', text: 'zero self-requests', pass: selfRequests.length === 0, value: selfRequests.length ? `stills ${selfRequests.join(', ')}` : '0' },
    { id: 'p1b', text: 'P1b: zero accepted stills with yaw error > 15° (taps simulated from the depth truth)', pass: simulate ? p1bOver15().length === 0 : null,
      value: !p1b.available ? 'not yet available in this code state' : !simulate ? 'available; not simulated in this run (see the p1b run)' : p1bValue() },
  ];
  const limits = [
    'Still-level replay: the stills are the ones shot for the recorded build\'s requests; the replayed controller charges each still to its own current request (attribution limit). No still is pruned or added.',
    'The AI\'s `next` and `blurred` are not in the diagnostics: next = null and blurred = false unless --ai-next reason (inferred from the logged reason, a sensitivity run).',
    'Live signals are synthesised at each still\'s recorded pose (aim from its transform, the last live Vision mask margin, angular rate 2°/s); the time between stills is not replayed, so the 20 s fallback never fires: a still the auto-shutter does not take in its 2.6 s window is pressed (counted under "pressed").',
    'Asks: every still shot while a request was current counts for it (strict); the on-target count shows which of them stood where the request asked (the rest were shot for the recorded build\'s requests).',
    'Gate bounds as written in §10: "bottom by still 12" (0-based, the 13th still) and "done within 12 stills" cannot both hold on t5\'s recorded order when the bottom first appears at still 12; the report keeps the bounds unchanged.',
    'Turn: the still\'s own recorded alignment and the host\'s last live turn (turnLive) are fed as recorded; the native tracker (Swift ICP) is not re-run.',
    'P1b: the ±20° native refinement is Swift ICP on depth and is not replayable in TS; the tap-only model below shows the residual the tracker would have to refine. Truth 64° and −65° are not quarter turns.',
  ];
  return {
    captureId: capture.captureId, aiNext: aiNextMode, rows, shotsPerRequest, onTargetPerRequest, askEpisodes, doneAt, endedAt, endReason, selfRequests,
    noveltyBlocked: rows.filter((r) => r.noveltyBlocked).map((r) => r.index), pressed: rows.filter((r) => r.fired === 'press').map((r) => r.index),
    fallback: rows.filter((r) => r.fired === 'fallback').map((r) => r.index), strict: options.strict === true,
    recordedShotsPerStep, p1b: p1bResult, criteria, limits,
  };
}

// MARK: - Report

export function reportMarkdown(report: ReplayReport, header: Record<string, string> = {}): string {
  const lines: string[] = [];
  lines.push(`# OC-12 replay gate: ${report.captureId}`, '');
  for (const [k, v] of Object.entries(header)) lines.push(`- ${k}: ${v}`);
  lines.push(`- AI next: ${report.aiNext}; P1b taps simulated: ${report.rows.some((r) => r.p1b) ? 'yes' : 'no'}`, '', '## Gate (§10)', '', '| Criterion | Result | Value |', '|---|---|---|');
  for (const c of report.criteria) lines.push(`| ${c.text} | ${c.pass === null ? 'N/A' : c.pass ? 'PASS' : 'FAIL'} | ${c.value} |`);
  lines.push('', `Pressed (auto-shutter did not fire in the window): ${report.pressed.join(', ') || 'none'}; novelty-blocked: ${report.noveltyBlocked.join(', ') || 'none'}.`);
  lines.push(`Live azimuth unknown (the novelty gate cannot tell, by design): ${report.rows.filter((r) => r.source === 'controller' && !r.liveAzimuthKnown).map((r) => r.index).join(', ') || 'none'}.`);
  lines.push(`Ask episodes (request became current): ${Object.entries(report.askEpisodes).map(([k, v]) => `${k}×${v}`).join(', ') || 'none'}.`);
  const fired = report.rows.filter((r) => r.source === 'controller' && r.fired !== 'none').length;
  lines.push(`Fallback share (stills the 20 s fallback fired, of the controller's fired stills): ${report.fallback.length}/${fired}${report.fallback.length ? ` (${report.fallback.join(', ')})` : ''}.`);
  if (report.strict) {
    const requests = [...new Set([...Object.keys(report.shotsPerRequest), ...Object.keys(report.askEpisodes)])];
    lines.push(`Strict request criterion (every still charged to the current request): ${requests.map((k) => `${k}: ${report.shotsPerRequest[k] ?? 0} charged, ${report.askEpisodes[k] ?? 0} ask episodes`).join('; ') || 'none'}.`);
  }
  lines.push(`Recorded build, stills per logged step past the opening: ${Object.entries(report.recordedShotsPerStep).map(([k, v]) => `${k}×${v}`).join(', ')}.`, '');
  lines.push('## Per still', '', '| # | src | rec auto | rec step | shot for | fired | prompt before | label | AI | next | why | top | bottom | done | self | missing | dropped |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of report.rows) {
    lines.push(`| ${r.index} | ${r.source} | ${r.recordedAuto ? 'y' : 'n'} | ${r.recordedStep ?? ''} | ${r.shotFor ?? ''} | ${r.fired}${r.noveltyBlocked ? ' (novelty)' : ''} | ${r.promptBeforeFire ?? ''} | ${r.label} | ${r.aiFace ?? ''} | ${r.requestAfter ?? ''} | ${r.whyAfter ?? ''} | ${r.topCredited ? 'y' : 'n'}${r.pureTop !== r.topCredited ? `/pure ${r.pureTop ? 'y' : 'n'}` : ''} | ${r.bottomCredited ? 'y' : 'n'}${r.pureBottom !== r.bottomCredited ? `/pure ${r.pureBottom ? 'y' : 'n'}` : ''} | ${r.done ? 'y' : 'n'} | ${r.selfRequest ? 'SELF' : ''} | ${r.missingSides.join(',')} | ${(r.dropped ?? ['n/a']).join(',')} |`);
  }
  lines.push('', '## P1b', '', `- Available: ${report.p1b.available ? 'yes' : 'no'} (${report.p1b.detection})`);
  const sims = report.rows.filter((r) => r.p1b);
  if (sims.length) {
    lines.push('- Simulated taps (truth from depth, not from the AI; host modelled tap-only, accepted within ±20°):', '',
      '| # | truth° | host yaw° | error° | accepted | tapped | question |', '|---|---|---|---|---|---|---|');
    for (const r of sims) lines.push(`| ${r.index} | ${r.p1b!.truth ?? '–'} | ${r.p1b!.yaw} | ${r.p1b!.error ?? '–'} | ${r.p1b!.accepted ? 'y' : 'n'} | ${r.p1b!.tapped ? 'y' : ''} | ${r.p1b!.question ?? ''} |`);
    lines.push('');
  }
  if (report.p1b.model.length) {
    lines.push('- Tap-only model from the depth truth (not the phone\'s code; truth from depth, not from the AI):', '', '| # | truth° | tap° | assumed° | residual° |', '|---|---|---|---|---|');
    for (const m of report.p1b.model) lines.push(`| ${m.index} | ${m.truth} | ${m.tap} | ${m.assumed} | ${m.residual} |`);
    const over15 = report.p1b.model.filter((m) => Math.abs(m.residual) > 15).map((m) => m.index);
    const over20 = report.p1b.model.filter((m) => Math.abs(m.residual) > 20).map((m) => m.index);
    lines.push('', `Residual > 15°: ${over15.join(', ') || 'none'}; > 20° (outside the ±20° refinement): ${over20.join(', ') || 'none'}.`);
  }
  lines.push('', '## Limits', '', ...report.limits.map((l) => `- ${l}`), '');
  return lines.join('\n');
}

// MARK: - CLI

/** The command line; also run from jest (`objectCaptureReplayRun.test.ts`), because plain node cannot load the RN-flavoured TS cycle. */
export async function main(argv: string[]): Promise<void> {
  /* eslint-disable @typescript-eslint/no-require-imports -- node built-ins, loaded only by the command (jest has no dynamic import) */
  const fs = require('node:fs') as typeof NodeFs;
  const path = require('node:path') as typeof NodePath;
  const { execSync } = require('node:child_process') as typeof NodeChildProcess;
  const { createHash } = require('node:crypto') as typeof NodeCrypto;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const captureDir = arg('capture'), diagnostics = arg('diagnostics');
  if (!captureDir || !diagnostics) throw new Error('usage: replay-capture.ts --capture <folder> --diagnostics <jsonl> [--tag <name>] [--ai-next none|reason]');
  const repo = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
  const capture = parseCapture(fs.readFileSync(path.join(captureDir, 'manifest.json'), 'utf8'), fs.readFileSync(diagnostics, 'utf8'));
  // Review M8: the capture id becomes a path segment: only a UUID.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(capture.captureId)) throw new Error(`captureId is not a UUID: ${JSON.stringify(capture.captureId)}`);
  const truth = capture.captureId === T5_CAPTURE_ID ? T5_TRUTH_TURN_DEG : null;
  const head = execSync('git rev-parse --short HEAD', { cwd: repo, encoding: 'utf8' }).trim();
  // The replay runs the TS under apps/mobile/src (objectCapture and what it imports); the native modules are not run.
  const stateOf = (paths: string, what: string) => {
    const status = execSync(`git status --short -- ${paths}`, { cwd: repo, encoding: 'utf8' }).trim();
    if (!status) return `${what} clean at HEAD`;
    const diff = execSync(`git diff HEAD -- ${paths}`, { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 });
    const untracked = execSync(`git ls-files --others --exclude-standard -- ${paths}`, { cwd: repo, encoding: 'utf8' })
      .split('\n').filter(Boolean).map((f) => `${f}\n${fs.readFileSync(path.join(repo, f), 'utf8')}`).join('\n');
    return `${what} modified (${status.split('\n').length} paths: ${status.split('\n').map((l) => l.trim()).join('; ')}; diff sha256 ${createHash('sha256').update(diff + untracked).digest('hex').slice(0, 12)})`;
  };
  const codeState = arg('code-state') ?? `HEAD ${head}; ${stateOf('apps/mobile/src', 'TS under test (apps/mobile/src)')}; ${stateOf('apps/mobile/modules', 'native modules (not replayed)')}`;
  const p1bOn = detectP1b().available && truth !== null;
  const runs: { name: string; options: ReplayOptions }[] = [
    { name: 'recorded turns, ai-next none', options: { aiNext: 'none', truth } },
    { name: 'recorded turns, ai-next reason (sensitivity)', options: { aiNext: 'reason', truth } },
    ...(p1bOn ? [{ name: 'P1b taps simulated from the depth truth, ai-next none', options: { aiNext: 'none' as const, truth, p1b: true } }] : []),
    { name: 'strict: fallback for every press, ai-next none', options: { aiNext: 'none', truth, strict: true } },
  ];
  const outDir = path.join(repo, 'oc12-experiments-out', 'replay', capture.captureId);
  fs.mkdirSync(outDir, { recursive: true });
  const tag = arg('tag');
  const reports: Record<string, ReplayReport> = {};
  let md = '';
  for (const run of runs) {
    const report = await replay(capture, run.options);
    reports[run.name] = report;
    md += reportMarkdown(report, { Run: run.name, 'Code state': codeState, Stills: String(capture.stills.length), 'Turn mode': capture.turnMode, 'Run at': new Date().toISOString() }) + '\n';
    process.stdout.write(`\n== ${capture.captureId} | ${codeState} | ${run.name}\n`);
    for (const c of report.criteria) process.stdout.write(`${c.pass === null ? 'N/A ' : c.pass ? 'PASS' : 'FAIL'}  ${c.text}: ${c.value}\n`);
    process.stdout.write(`pressed: ${report.pressed.join(',') || 'none'} | fallback: ${report.fallback.join(',') || 'none'} | novelty-blocked: ${report.noveltyBlocked.join(',') || 'none'} | recorded build shots: ${JSON.stringify(report.recordedShotsPerStep)}\n`);
  }
  const json = JSON.stringify({ codeState, captureDir: '<by path, outside the repo>', reports }, null, 2);
  for (const suffix of tag ? ['', `-${tag}`] : ['']) {
    fs.writeFileSync(path.join(outDir, `report${suffix}.json`), json);
    fs.writeFileSync(path.join(outDir, `report${suffix}.md`), md);
  }
  process.stdout.write(`\nwrote ${path.relative(repo, outDir)}/report${tag ? `{,-${tag}}` : ''}.{json,md}\n`);
}

if (typeof require !== 'undefined' && require.main === module) {
  main(process.argv.slice(2)).catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`); process.exit(1); });
}
