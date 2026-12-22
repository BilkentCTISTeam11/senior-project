import { FIXED_PRODUCT_SENTENCES_RELEASED } from './unreadSentences';
import {
  aiReasonForLog, aiTurnedOff, captureAiErrorCode, type AiFace, type AiImage, type AiTemplate, type CaptureAiReply, type GuideAnswer, type RecogniseAnswer,
} from './captureAi';
import {
  AI_FACE_MIN_CONFIDENCE, coverage, floorClampedTarget, HORIZONTAL_SIDES, nextRequest, notShotTargetsOf, phoneFace, poseFromPosition, poseFromTransform,
  requestStep, sameRequest, sidesOfStill, stillCounts, stillLabel, type AiLeftRight, type Coverage, type CoverageRequest, type CoverageStill,
  type StillLabel,
} from './coverage';
import {
  PRODUCT_CAPTURE_TEMPLATES, type ProductCaptureFace, type ProductCaptureFrameLabel, type ProductCaptureSide, type ProductCaptureSize,
  type ProductCaptureTemplateId,
} from './depthCapture';
import {
  DIRECTION_PROMPTS, guide, latchOf, NO_LATCH, NO_PROMPT, parseSignals, promptFor, shutter, SHUTTER_START, steadyPrompt, TARGET_FALLBACK_MS,
  type CaptureSignals, type Guidance, type PoseLatch, type PromptKey, type ShownPrompt, type ShutterState, type SignalBox, type SignalTurn, type TurnMode,
} from './guidance';
import { failureFacts } from './xhrPost';

/** OC-12 P2.5: a recorder event's fields (recording.ts). */
export type RecordFields = Record<string, unknown>;
import type { DialSide, DialState, DiagnosticsValue, GuidedAction, GuidedActionDetail, GuidedChoice, GuidedStill, StillTurn } from './guidedCapture';
import { stepDistance, templateRoles, type ShotStep } from './shotPlan';

/**
 * OC-12 §20 (capture flow v2, docs/tasks/capture/OC-12-measured-skeleton.md §20.1-20.2): the JS side of a live guided
 * capture. It takes the native signals and button actions, runs the rule engine (guidance.ts) and the auto-shutter, and
 * keeps the capture's coverage (coverage.ts) instead of a fixed plan:
 * 1. The AR measure lines are the host's own; while they are up (`measure: "measuring"`) no still is taken.
 * 2. The first two view stills are the front and the front-left three-quarter. Then the AI names the product
 *    (`recognise`): one line with "Onayla" and "Değiştir" (the template chips); `none` stops the stills at once and offers
 *    the photo route; no answer in 5 s or any error shows the chips with a line that the AI could not be reached.
 * 3. After each later still the guidance call (`guide`, 4 s) may judge it blurred, name the parts it shows and the next
 *    view or part; without its answer the rules choose. The shutter waits while the call is out, and so does the end:
 *    the stop rule and the cap are checked again when the answer comes, the call fails or its 4 s run out.
 * 4. The capture ends by itself when the stop rule holds (or at the cap, the missing sides labelled not shot).
 * 5. CLO (c): only stills with a product mask go to the AI (cropped to the product by the host); without one the call is
 *    not made (`code: NO_MASK` in the diagnostics) and the rules or the chips decide.
 * OC-12 §21 (capture flow v3):
 * 6. Each still is labelled with a face (coverage.ts `stillLabel`): the AI's (the name call's `faces` for the opening's
 *    stills, the guidance call's for later ones) when sure enough, else the phone's estimate from the still's pose, else
 *    unknown; the label goes to its manifest frame (`setFrameLabel`). The coverage counts sides by the labels.
 * 7. After "Doğru" the vendor chooses how to shoot: walk round the product, turn it, or either ("İkisi", the default). With
 *    the turn tracked (the host's floor-plane ICP) the locked box turns with the product, so the poses are in the product's
 *    frame; the direction prompts then say which way to turn the product (or either, for "İkisi").
 * 8. The dial of the five sides goes with every line.
 * OC-12 §22.5 (wave 2):
 * 9. The turn words name where the product's front should point ("Ürünü çevir: önü senin soluna baksın"), chosen by the
 *    side asked (`turnAction`).
 * 10. While a guidance call is out the line says the AI is looking; an answer in time about the latest still shows, for
 *    AI_SEEN_LINE_MS, what it saw and what comes next in closed words (never the model's reason), or, for a horizontal
 *    face other stills already show while a horizontal side is missing, that the face is done and the turn to that side.
 *    These lines show only in turn and "İkisi" modes with the turn tracked (as `turnLine`), never over a safety,
 *    tracking, shutter or "stored" line; walk mode (and a host that does not track the turn) keeps its lines as before.
 * Its effects are injected, so it is tested without the native host or the network.
 */
export type GuidedControllerDeps = {
  /** Translated text (i18next's `t`). */
  t(key: string, options?: Record<string, unknown>): string;
  setLine(line: string, progress: string, notShotEnabled: boolean, choices: GuidedChoice[], dial?: DialState): void;
  setNotShot(targets: string[]): Promise<void>;
  capture(request: { target: string; role: 'view' | 'closeup'; part: string | null; auto: boolean }): Promise<unknown>;
  now(): number;
  /** The vendor's hints (sent with the name call). */
  hints: Readonly<Record<string, string>>;
  /** The typed size (metres), for the size question's numbers (§19); null or absent when none was typed. */
  declared?: ProductCaptureSize | null;
  /** The coverage after every change (the screen's progress). */
  onProgress?(coverage: Coverage): void;
  /**
   * OC-12 §19 / §20, the test build's diagnostics: one line per change of the prompt key or the shutter phase
   * (`{event: 'prompt', prompt, shutter, step}`), per failed still (`{event: 'stillFailed', code, step}`) and per AI call
   * (`{event: 'ai', kind, ok, ms, usd | code, template}`). Keys, ids, numbers and closed words only: never a line, a
   * hint, an image or an answer's text.
   */
  log?(fields: Record<string, DiagnosticsValue>): void;
  /**
   * OC-12 P2.5, the test stack's recorder (recording.ts; absent when the capture is not recorded): the prompt lines (key
   * and line), every shutter decision (`auto`, `fallback`, `press`, `novelty_block`, `drop`, `failed`), each stored
   * still's result, the actions and choices, and the turn taps and chips. Fire and forget: it never throws into the
   * controller and is never awaited.
   */
  record?(event: string, fields: RecordFields): void;
  /** §20: the native header's template, the manifest's unseen sides and the host's own end. */
  setTemplate?(templateId: ProductCaptureTemplateId): Promise<boolean>;
  /** OC-14 template optional: the capture goes on without a template (the header's `templateNone`). */
  setNoTemplate?(): Promise<boolean>;
  setUnseen?(sides: ProductCaptureSide[]): Promise<boolean>;
  end?(kind: 'finished' | 'cancelled' | 'paused'): Promise<boolean>;
  /** §20.3: a stored still's crop for the AI, and the two calls. Absent: the rules and the chips only. */
  aiImage?(index: number): Promise<AiImage>;
  /** §21: the start choice into the host, and a stored still's label into its manifest frame. */
  setTurnMode?(mode: TurnMode): Promise<boolean>;
  setFrameLabel?(index: number, face: ProductCaptureFace, confidence: number | null): Promise<boolean>;
  /**
   * OC-12 §23 P1b: the vendor's "Çevirdim" into the host's turn tracker (the product turned by `delta` radians, the
   * tracker's sign), or with `replace` the chip's answer for the last tap. P1 follow-up 2: the dropped sides (the
   * manifest's `droppedRequests`).
   */
  setTurned?(delta: number, replace: boolean): Promise<boolean>;
  setDropped?(sides: ProductCaptureSide[]): Promise<boolean>;
  recognise?(images: AiImage[], hints: Record<string, string>, confirmedSize: ProductCaptureSize | null): Promise<CaptureAiReply<RecogniseAnswer>>;
  guideAi?(image: AiImage, coverage: { sidesSeen: ProductCaptureSide[]; partsSeen: string[] }, parts: string[], product: string | null): Promise<CaptureAiReply<GuideAnswer>>;
};

/**
 * A resumed draft's stored still: its pose is found once the box is known again. Flow v3 review (finding 3): a still shot
 * with the turn tracked (its `turnEpoch`, or an older draft's `productYaw`) belongs to an earlier epoch: it keeps its stored
 * label and is never posed against the new lock.
 */
export type ResumedStill = {
  index: number; role: 'view' | 'closeup'; sharpness: number; mask: boolean; transform: number[] | null;
  /** §21.2: the label the draft kept (its face and, for the AI's, the confidence); §21.3: its turn-mode yaw (radians) and epoch. */
  face?: AiFace | null; faceConfidence?: number | null; productYaw?: number | null; turnEpoch?: number | null;
};

export type GuidedStart = {
  templateId: ProductCaptureTemplateId;
  /** The vendor confirmed the template already (a resumed draft): no name call. */
  templateConfirmed: boolean;
  /** OC-14 template optional: a resumed draft that goes on without a template (no name call, no template's parts). */
  templateNone?: boolean;
  againstWall: boolean;
  bottomVisible: boolean;
  /** The size was confirmed in AR in an earlier session (a resumed draft). */
  sizeConfirmed?: boolean;
  stills?: readonly ResumedStill[];
  /** Flow v3 review (finding 7): the start choice a resumed draft kept. */
  captureMode?: TurnMode;
  /**
   * OC-12 §12 I4: a failed card's append asks for this many new stills (capped by the frames left) before the capture
   * ends; absent: a normal run (a finished one ends after its first new still once the coverage is done).
   */
  appendStills?: number;
  /** OC-12 §12 I4: the sides already dropped (the draft's `droppedRequests`), never asked again. */
  dropped?: ProductCaptureSide[];
  /**
   * OC-14 §4: the card's one request's side (`singleRequest`) for its append (no `appendStills`). In walk mode it is asked
   * while no still of this run counts for it and it was not dropped; turn and "İkisi" mode ignore it.
   */
  appendSide?: ProductCaptureSide;
};

export type ControllerPhase = 'shooting' | 'recognising' | 'proposal' | 'choosing' | 'finishing' | 'ended';

/**
 * OC-12 §19: the size question's numbers, W×D×H in whole centimetres, and the difference per side computed from those
 * rounded numbers (so the line adds up): `{ measured: '96×88×101', declared: '80×85×100', difference: '+16/+3/+1' }`.
 */
export function sizeCheckNumbers(measured: ProductCaptureSize, declared: ProductCaptureSize): { measured: string; declared: string; difference: string } {
  const cm = (size: ProductCaptureSize) => [size.width, size.depth, size.height].map((m) => Math.round(m * 100));
  const m = cm(measured), d = cm(declared);
  const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
  return { measured: m.join('×'), declared: d.join('×'), difference: m.map((value, i) => signed(value - d[i]!)).join('/') };
}

const CODE = /^[A-Z][A-Z0-9_]{0,31}$/;

/** A rejection's code: its `code` when it is one (an upper-case word), else `fallback`. */
export function guidedErrorCode(error: unknown, fallback = 'UNKNOWN'): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : null;
  return typeof code === 'string' && CODE.test(code) ? code : fallback;
}

/** An AI error's code for the diagnostics: the call's own, else the host's (`NO_MASK`, `NOT_FOUND`, ...), else `UNKNOWN`. */
function aiErrorCode(error: unknown): string {
  const code = captureAiErrorCode(error);
  return code === 'UNKNOWN' ? guidedErrorCode(error) : code;
}

/**
 * Device test 2: why the current request is asked, for its line and the diagnostics: the opening's two views, a side not
 * seen yet, a part's close-up not seen yet, one more view (the size or the view count is short), the last still did not
 * count, or the AI chose it (a missing side or part too; its line says which).
 */
export type RequestWhy = 'opening' | 'missing_side' | 'missing_part' | 'more_views' | 'retake' | 'ai';

/** A signal gap longer than this (ms) counts as this much towards the 20 s fallback (the session was stopped). */
const MAX_TICK_MS = 1000;
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** OC-12 §19: a failed still's line (with its code) stays this long before the guidance speaks again (ms). */
export const STILL_FAILED_LINE_MS = 4000;
/** OC-12 §20.2: after a blurred still, "biraz daha sabit" stays this long (ms). */
export const BLURRED_LINE_MS = 3000;
/** OC-12 §20.1: the guidance call's answer counts only within this time of the still (ms); the shutter waits for it. */
export const GUIDE_WAIT_MS = 4000;
/** Review M3: past GUIDE_WAIT_MS a late label may still land this long; a still's miss is counted after it (or after this). */
export const LATE_LABEL_WAIT_MS = 4000;
/** After this many guidance calls in a row without an answer, the capture stops calling (offline). */
export const MAX_GUIDE_FAILURES = 2;
/** OC-12 §22.5 W2.3: the line on what the AI saw (or W2.4, that the face is done) stays this long after its answer (ms). */
export const AI_SEEN_LINE_MS = 3000;
/**
 * OC-12 §23 P1.4: a view pose within this angle (degrees, between the directions from the box centre) and this distance
 * difference (m) of an earlier still that counts is not new: the auto-shutter does not fire there (a press still does).
 */
export const NOVELTY_ANGLE_DEG = 15;
export const NOVELTY_DISTANCE_M = 0.1;
/** P1.4: a request shot this many times without adding coverage is dropped ("Bu açıyı alamadık…") and not asked again. */
export const MAX_REQUEST_SHOTS = 2;
/** P1.4: the line that a request was dropped stays this long (ms). */
export const DROPPED_LINE_MS = 3000;

export type HorizontalSide = (typeof HORIZONTAL_SIDES)[number];
const isHorizontal = (side: string | null): side is HorizontalSide => side !== null && (HORIZONTAL_SIDES as readonly string[]).includes(side);

/** The turn words' keys (`objectCapture.guided.turn.actions` / `.lower`). */
export type TurnAction = 'turn_left' | 'turn_right' | 'show_back' | 'show_front';

/**
 * OC-12 §22.5 W2.2: the turn that brings a side to the phone. The words name where the product's front should point,
 * seen by the vendor behind the phone ("önü senin soluna baksın"), so they follow from the side asked, not from where the
 * camera stands now. The contract names a side as a person in front of the product facing it does: with its front to the
 * vendor's left the product shows its right side to the camera, so the right side is `turn_left` and the left side
 * `turn_right`; the back and the front are named by what faces the phone, and so are the top and the bottom (shot from
 * above and below the front, azimuth 0). Seen from the front half this is the §21.3 mapping (the camera should go right
 * round the product: `turn_left`); from the back half the prompt's direction would name the wrong end state. Without a
 * side (the opening's three-quarter, at -45°) the prompt's direction decides.
 */
export function turnAction(side: string | null, prompt: 'left' | 'right'): TurnAction {
  if (side === 'back') return 'show_back';
  if (side === 'front' || side === 'top' || side === 'bottom') return 'show_front';
  if (side === 'right') return 'turn_left';
  if (side === 'left') return 'turn_right';
  return prompt === 'right' ? 'turn_left' : 'turn_right';
}

/**
 * §22.5 W2.3/W2.4 (wave 2 review, I2): the lines the AI's lines never replace: the shutter's own (a still being taken,
 * stored, failed, blurred, shot from here), the measure lines and the size question, and the safety and tracking prompts.
 */
const AI_LINE_BLOCKED: ReadonlySet<string> = new Set(['capturing', 'stored', 'still_failed', 'blurred', 'shoot_here', 'dropped', 'measure', 'size_check',
  'tracking', 'slow_down', 'more_light', 'find_floor', 'pick_product', 'find_product']);

const OPENING: readonly CoverageRequest[] = [{ side: 'front' }, { opening: 'three_quarter' }];

/**
 * `hasMask`: the host stored a product mask with the still (its AI crop can be made; CLO row (c)). `turn`: its own
 * alignment (§21.3). `written`: the label last sent to its manifest frame.
 */
type Still = CoverageStill & {
  transform: number[] | null; hasMask: boolean; request?: CoverageRequest | null; turn?: StillTurn | null; written?: string;
  /** Flow v3 review (finding 3): a resumed still of an earlier turn epoch: never posed against this session's lock. */
  earlierEpoch?: boolean;
  /**
   * OC-14 Finding B: a still of the resumed draft (not of this run) and the phone label its manifest frame holds (none when
   * the label is the AI's or unknown), kept when a walk-mode resume's lock has the viewer's front.
   */
  resumed?: boolean;
  keptFace?: Exclude<AiFace, 'unknown'> | null;
  /** §23 P1.4: whether this still's shot was counted against its request yet (once its guidance call settled). */
  evaluated?: boolean;
  /**
   * P1 follow-up 1: shot for its request (auto-fired on it, the 20 s fallback for it, or a press while it was the current
   * request with the pose within the predicate's tolerance of its target): only such a still can be a miss.
   */
  shotFor?: boolean;
  /** P1b: the side the last "Çevirdim" implied, for the first still after the tap (its label is checked against it). */
  afterTap?: HorizontalSide;
  /** Review M3: a guidance call's label may still land until then: the still's miss is counted after it (or after the wait). */
  labelUntil?: number;
};

/** Flow v3 review (finding 9): a still's label as its manifest frame keeps it. */
export type FrameLabel = ProductCaptureFrameLabel;

/** §21.3: the locked box turned with the product (the same size and floor; its centre shifted, its yaw turned). */
export function turnedBox(box: SignalBox, turn: { yaw: number; shiftX: number; shiftZ: number } | null | undefined): SignalBox {
  if (!turn || ![turn.yaw, turn.shiftX, turn.shiftZ].every(Number.isFinite)) return box;
  const yaw = Math.atan2(Math.sin(box.yaw + turn.yaw), Math.cos(box.yaw + turn.yaw));
  return { ...box, centre: [box.centre[0] + turn.shiftX, box.centre[1], box.centre[2] + turn.shiftZ], yaw };
}

/** §21.3: the dial's sides (the bottom is not on it). */
export const DIAL_SIDES: readonly DialSide[] = ['front', 'right', 'back', 'left', 'top'];

/** The label as its manifest frame keeps it (a change is written again). */
function labelKey(label: { face: AiFace; confidence: number | null }): string {
  return `${label.face}:${label.confidence ?? ''}`;
}

/**
 * OC-12 §23 P1.7: the face a manifest frame (and the native host's word lists) takes: P1 follow-up 3, every AI face,
 * the bottom included (the manifest's faces and the native lists have it now; the server's reader since 3d4ef84d).
 */
export function manifestFace(label: { face: AiFace; confidence: number | null }): { face: ProductCaptureFace; confidence: number | null } {
  return { face: label.face, confidence: label.confidence };
}

/**
 * OC-12 §23 P1b: the product's yaw (radians, the host tracker's sign; the phone stays at the lock's front) that shows a
 * horizontal side to the phone: with the front to the vendor's left (-90°) the camera sees the right side (the contract).
 */
export const SIDE_YAW: Readonly<Record<HorizontalSide, number>> = { front: 0, right: -Math.PI / 2, back: Math.PI, left: Math.PI / 2 };
/** P1b: the turns a "Çevirdim" adds, and the answers to "Ne kadar çevirdin?". */
export type QuarterTurn = 'left' | 'right' | 'half';
export const QUARTER_TURN_YAW: Readonly<Record<QuarterTurn, number>> = { left: -Math.PI / 2, right: Math.PI / 2, half: Math.PI };
export const TURN_ANSWERS = ['quarter_left', 'quarter_right', 'half', 'none'] as const;
export type TurnAnswer = (typeof TURN_ANSWERS)[number];
const TURN_ANSWER_YAW: Readonly<Record<TurnAnswer, number>> = { quarter_left: -Math.PI / 2, quarter_right: Math.PI / 2, half: Math.PI, none: 0 };
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** P1b: the turn that brings `side` to the phone from the product's yaw `current`, or null when it faces the phone already. */
export function quarterTurn(side: HorizontalSide, current: number): QuarterTurn | null {
  const quarters = Math.round(wrapAngle(SIDE_YAW[side] - current) / (Math.PI / 2));
  return quarters === 0 ? null : quarters === -1 ? 'left' : quarters === 1 ? 'right' : 'half';
}

/** §23 P1.4: the angle (degrees) between two poses' directions from the box centre. */
function poseAngle(a: { azimuth: number; elevation: number }, b: { azimuth: number; elevation: number }): number {
  const r = Math.PI / 180;
  const dir = (p: { azimuth: number; elevation: number }) => [Math.sin(p.azimuth * r) * Math.cos(p.elevation * r), Math.sin(p.elevation * r),
    Math.cos(p.azimuth * r) * Math.cos(p.elevation * r)];
  const [u, v] = [dir(a), dir(b)];
  const dot = u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}

export class GuidedController {
  private state: ShutterState = SHUTTER_START;
  private failure: { code: string; until: number } | null = null;
  private autoDisarmed = false;
  private lastLogged = '';
  /** P2.5: the last prompt key logged and the last line recorded; whether the novelty gate is holding the auto-shutter. */
  private recordKey = '';
  private lastRecorded = '';
  private noveltyHeld = false;
  private sizeAccepted = false;
  private lastPrompt: PromptKey | null = null;
  private lastSent = '';
  private phaseValue: ControllerPhase = 'shooting';
  private templateId: ProductCaptureTemplateId;
  private templateConfirmed: boolean;
  /**
   * OC-14 template optional: the capture goes on without a template (the AI's `none` or the "Başka bir ürün" chip) on the
   * generic coverage loop. `templateConfirmed` keeps its meaning (a real template); the flow waits on `templateDecided`.
   */
  private templateNone: boolean;
  private aiParts: string[] | null = null;
  private answer: RecogniseAnswer | null = null;
  private aiUnreachable = false;
  private aiOff = false;
  private guideFailures = 0;
  private pendingGuide: { still: Still; until: number } | null = null;
  /** The host's ARKit session number last seen in the signals (null before one, or from an older host). */
  private segment: number | null = null;
  private turnGeneration: number | null = null;
  private blurredUntil = 0;
  private readonly stills: Still[];
  private storedThisRun = 0;
  private openingDone = 0;
  private request: CoverageRequest = OPENING[0]!;
  private skippedSides: ProductCaptureSide[] = [];
  private skippedParts: string[] = [];
  private box: CaptureSignals['box'] = null;
  /**
   * Device test 2: the box frozen at "Doğru" (or, with a size confirmed earlier, the first box after a resume, a retry or
   * a new tap): guidance, poses and coverage use it, never the live box after it.
   */
  private lockedBox: SignalBox | null = null;
  /** Device test 2: the pose gates that passed last, the prompt shown and since when, the time spent directed to the target. */
  private latch: PoseLatch = NO_LATCH;
  private shown: ShownPrompt = NO_PROMPT;
  private latchKey = '';
  private directedMs = 0;
  private lastTick: number | null = null;
  /** §23 P1.4: requests shot once without adding coverage (asked once more, after the fresh ones) and dropped ones. */
  private tried: CoverageRequest[] = [];
  private dropped: CoverageRequest[] = [];
  private readonly misses = new Map<string, number>();
  private droppedUntil = 0;
  private retake = false;
  private fromAi = false;
  private signals: CaptureSignals | null = null;
  /** §21.3: the host's tracked turn on the last signals (null while not tracked). */
  private liveTurn: SignalTurn | null = null;
  private confirmedSize: ProductCaptureSize | null = null;
  private sizeConfirmed: boolean;
  /** §21.3: the start choice ("İkisi" until the vendor picks one) and whether it was offered and answered. */
  private turnModeValue: TurnMode = 'both';
  private modeChosen = false;
  /** Flow v3 review (finding 5): the host's last accepted turn (a refused alignment poses its still against it). */
  private lastAccepted: { yaw: number; shiftX: number; shiftZ: number } | null = null;
  /** Flow v3 review (finding 9): every label this run decided (the request carries the ones the host could no longer take). */
  private readonly decided = new Map<number, FrameLabel>();
  /** The AI calls in flight, so the screen can wait for their labels before the request (`settled`). */
  private readonly inFlight = new Set<Promise<unknown>>();
  /** OC-12 §22.5 W2.3/W2.4: the line on the last guidance answer and until when it shows. */
  private aiLine: { text: string; until: number } | null = null;
  /** P1 follow-up 1: the live pose fills the current request's target (the pose gates of the last guidance, no fallback). */
  private poseOnTarget = false;
  /**
   * OC-12 §23 P1b: the product's yaw the vendor's taps imply (null before one: the host's last accepted turn, else 0), the
   * last tap (its side, the yaw it was added to, and whether its first still was checked) and the open question.
   */
  private expectedYaw: number | null = null;
  private tap: { side: HorizontalSide; base: number; yaw: number; since: number; checked: boolean } | null = null;
  private turnQuestion = false;
  /**
   * Review I3: a tap or chip is applied only when the host's `setTurned` resolves true; while it is out the shutter waits
   * and no button shows. `turnEpoch` changes whenever the turn facts are cleared, so a late answer for an old lock is dropped.
   */
  private turnPending = false;
  private turnEpoch = 0;
  /** Review I6: whether the current lock's bottom is out of reach (decided from each lock, never from a live box). */
  private bottomUnreachable = false;
  /**
   * OC-12 §12 I4: an append's host was put in the append's mode (P2 review B2: "both" for a turned capture, "walk" for a
   * walked one); set only once the host said yes (P2 review minor), `walkPending` while it is asked.
   */
  private walkForced = false;
  private walkPending = false;

  constructor(private readonly start: GuidedStart, private readonly deps: GuidedControllerDeps) {
    this.templateId = start.templateId;
    this.templateConfirmed = start.templateConfirmed;
    this.templateNone = !start.templateConfirmed && start.templateNone === true;
    this.sizeConfirmed = start.sizeConfirmed === true;
    // §21.2: a resumed still keeps its label: an AI one as the AI's face; a phone one is made again from its pose, except
    // (flow v3 review, finding 3) for a still of an earlier turn epoch, whose stored label stands and which is never posed.
    this.stills = (start.stills ?? []).map((s) => {
      const earlierEpoch = typeof s.turnEpoch === 'number' || typeof s.productYaw === 'number';
      const ai = s.face && typeof s.faceConfidence === 'number' ? { face: s.face, confidence: s.faceConfidence } : null;
      const keptFace = !ai && s.face && s.face !== 'unknown' ? s.face : null;
      return { index: s.index, role: s.role, sharpness: s.sharpness, maskInside: s.mask, pose: null, measuredSize: null,
        transform: earlierEpoch ? null : s.transform, hasMask: s.mask, earlierEpoch, aiFace: ai, resumed: true, keptFace,
        storedFace: earlierEpoch ? keptFace : null,
        ...(earlierEpoch ? { azimuthKnown: false } : {}), evaluated: true,
        written: s.face ? labelKey({ face: s.face, confidence: s.faceConfidence ?? null }) : undefined };
    });
    // Flow v3 review (finding 7): the draft's start choice stands; a capture with stills is past the choice.
    if (start.captureMode) this.turnModeValue = start.captureMode;
    this.modeChosen = start.captureMode !== undefined || (start.stills !== undefined && start.stills.length > 0);
    // A resumed capture past its opening goes on from its coverage.
    const views = this.stills.filter((s) => s.role === 'view' && stillCounts(s)).length;
    this.openingDone = Math.min(OPENING.length, views);
    // OC-12 §12 I4: an append keeps the sides its capture dropped (they stay estimated, never asked a third time).
    if (start.dropped) this.dropped = [...new Set(start.dropped)].map((side) => ({ side }));
    // OC-14 §4: a walk-mode append from the card asks the card's side first.
    this.request = this.appendAsk() ?? this.ruleNext() ?? { side: 'front' };
  }

  get phase(): ControllerPhase { return this.phaseValue; }
  get shutterState(): ShutterState { return this.state; }
  /**
   * The template the capture uses now, whether the vendor confirmed it, whether it goes on without one (OC-14 template
   * optional: `id` is then the header's placeholder) and whether either was decided.
   */
  get template(): { id: ProductCaptureTemplateId; confirmed: boolean; none: boolean; decided: boolean } {
    return { id: this.templateId, confirmed: this.templateConfirmed, none: this.templateNone, decided: this.templateDecided };
  }
  private get templateDecided(): boolean { return this.templateConfirmed || this.templateNone; }
  get currentRequest(): CoverageRequest { return this.request; }
  /** The AI's parts, else a confirmed template's; none without a template (never the placeholder's). */
  get parts(): string[] { return this.aiParts ?? (this.templateConfirmed ? templateRoles(this.templateId) : []); }
  /** §21.3: how the vendor shoots (walk, turn or both). */
  get turnMode(): TurnMode { return this.turnModeValue; }
  /** §21.2: each still's label (index order). */
  get labels(): { index: number; label: StillLabel }[] { return this.stills.map((s) => ({ index: s.index, label: stillLabel(s, this.aiLeftRight()) })); }

  /**
   * OC-14 Finding A: in walk mode (the azimuth always known) the AI's left/right, chance level on the recorded side views,
   * neither labels a still nor credits a side; turn and "İkisi" mode keep trusting it.
   */
  private aiLeftRight(): AiLeftRight {
    return this.turnModeValue === 'walk' ? 'ignored' : 'trusted';
  }
  /**
   * Flow v3 review (finding 9): the labels this run decided, by frame (the last of each). A label decided after the host
   * ended (an AI answer past its 4 s, or after "Bitir") never reached the manifest; the screen sends these with the request.
   */
  /** OC-12 §12 P2.3: the host's last wall-behind reading (null: unknown, also from a host without it). */
  get wallBehind(): boolean | null { return this.signals?.wallBehind ?? null; }
  /** OC-12 §12 P2.3: the parts the AI named for the product (null when it named none). */
  get aiPartsNamed(): readonly string[] | null { return this.aiParts; }
  get frameLabels(): FrameLabel[] { return [...this.decided.values()].sort((a, b) => a.index - b.index); }

  /** Flow v3 review (finding 9): resolves when no AI call is in flight, or after `timeoutMs` (ms), whichever is first. */
  async settled(timeoutMs: number): Promise<void> {
    if (this.inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
    const calls = Promise.all([...this.inFlight].map((call) => call.catch(() => undefined))).then(() => undefined);
    try { await Promise.race([calls, timeout]); } finally { clearTimeout(timer); }
  }

  /** Keeps an AI call in `inFlight` until it settles. */
  private track<T>(call: Promise<T>): Promise<T> {
    this.inFlight.add(call);
    const done = () => { this.inFlight.delete(call); };
    call.then(done, done);
    return call;
  }

  /**
   * Flow v3 review (finding 9): a late AI face that changed what the coverage sees: the progress, and while shooting with
   * no other answer out, the rules again (the next request, or the end when the stop rule now holds).
   */
  private lateLabel(before: string, uncounted = false): void {
    // Review M3: a still whose miss waited for this label is counted now, whether or not the label changed the coverage.
    if (this.coverageKey() === before && !uncounted) return;
    if (this.phaseValue === 'shooting' && this.pendingGuide === null) this.advance();
    else this.deps.onProgress?.(this.coverage);
  }

  private coverageKey(): string {
    const cov = this.coverage;
    return JSON.stringify([cov.sidesSeen, cov.missingSides, cov.partsSeen]);
  }

  get coverage(): Coverage { return this.coverageOf(this.stills); }

  private coverageOf(stills: readonly Still[]): Coverage {
    return coverage(stills, { againstWall: this.start.againstWall || (FIXED_PRODUCT_SENTENCES_RELEASED && this.turnModeValue === 'walk'), bottomVisible: this.start.bottomVisible, sizeConfirmed: this.sizeConfirmed,
      templateId: this.templateConfirmed ? this.templateId : null, parts: this.templateDecided ? this.parts : [],
      // §23 P1.4: a dropped request is no longer required (the server estimates it), but it is not labelled "not shot".
      skippedSides: [...this.skippedSides, ...this.droppedSides()], skippedParts: [...this.skippedParts, ...this.droppedParts()],
      aiOff: this.aiOff, aiPending: this.pendingGuide?.still.index ?? null, aiLeftRight: this.aiLeftRight() });
  }

  private droppedSides(): ProductCaptureSide[] {
    return this.dropped.flatMap((r) => ('side' in r && !this.skippedSides.includes(r.side) ? [r.side] : []));
  }

  private droppedParts(): string[] {
    return this.dropped.flatMap((r) => ('part' in r && !this.skippedParts.includes(r.part) ? [r.part] : []));
  }

  // MARK: - Lines

  /**
   * Device test 2: why the step is asked, as the line's first clause ("Sağ yan henüz yok", "Arka görünmedi", "Kolçak
   * yakın plan eksik") and as the diagnostics' word.
   */
  why(step: ShotStep): { code: RequestWhy; line: string } {
    const { t } = this.deps;
    const cov = this.coverage;
    const side = 'side' in this.request ? this.request.side : null;
    const code: RequestWhy = this.retake ? 'retake' : this.fromAi ? 'ai'
      : !this.templateDecided && this.openingDone < OPENING.length ? 'opening'
        : step.part ? 'missing_part' : side && cov.missingSides.includes(side) ? 'missing_side' : 'more_views';
    if (code === 'retake') return { code, line: t('objectCapture.guided.why.retake') };
    if (code === 'opening') return { code, line: t(`objectCapture.guided.why.opening.${step.id === 'three_quarter' ? 'three_quarter' : 'front'}`) };
    if (step.part) {
      const part = t(`objectCapture.guided.roles.${step.part}`);
      const locale = t('objectCapture.guided.why.locale');
      return { code, line: t('objectCapture.guided.why.part', { part: part.charAt(0).toLocaleUpperCase(locale) + part.slice(1) }) };
    }
    if (side && cov.missingSides.includes(side)) return { code, line: t(`objectCapture.guided.why.missing.${side}`) };
    return { code: code === 'ai' ? 'ai' : 'more_views', line: t('objectCapture.guided.why.more') };
  }

  /**
   * The line for a step and prompt: why the step is asked, then what to do. The shutter's own lines (capturing, stored,
   * a blurred or failed still) say all there is to say and have no reason clause (it would name the next target).
   */
  line(step: ShotStep | null, prompt: PromptKey | 'complete' | 'still_failed' | 'press_shutter' | 'blurred' | 'shoot_here' | 'dropped', code = ''): string {
    const { t } = this.deps;
    if (!step && prompt === 'still_failed') return t('objectCapture.guided.prompts.still_failed', { code });
    if (!step || prompt === 'complete') return t('objectCapture.guided.prompts.complete');
    if (prompt === 'measure') return t('objectCapture.guided.prompts.measure');
    // §23 P1.4: a dropped request says so in one sentence of its own (no reason clause: it would name the next target).
    if (prompt === 'dropped') return t('objectCapture.guided.prompts.dropped');
    const text = t(`objectCapture.guided.prompts.${prompt}`, { code });
    if (prompt === 'capturing' || prompt === 'stored' || prompt === 'blurred' || prompt === 'still_failed') return text.charAt(0).toLocaleUpperCase(t('objectCapture.guided.why.locale')) + text.slice(1);
    // P1b: in turn mode a horizontal side the product does not show is asked as a quarter (or half) turn.
    const quarter = AI_LINE_BLOCKED.has(prompt) ? null : this.turnAsk();
    if (quarter) return t(`objectCapture.guided.turn.quarter.${quarter.turn}`);
    if (this.tap && !AI_LINE_BLOCKED.has(prompt) && this.turnModeValue === 'turn' && (prompt === 'left' || prompt === 'right') && this.turnLine(step, prompt)) {
      // After the tap the host looks for the turned product within its prior: no walking words, no turn again.
      return t('objectCapture.guided.turn.settling');
    }
    const turned = this.turnLine(step, prompt);
    if (turned) return turned;
    return `${this.why(step).line}: ${text}`;
  }

  /**
   * OC-37 §9 (owner: a product that can be turned is turned in front of a still phone): the words name only the turn, also
   * under "İkisi" (the default). Except there with an ambiguous alignment (a round or square footprint): a turn is then not
   * seen and the host takes the capture as walking, so the line keeps both ways. A product that stays put has its own choice.
   */
  private turnWordsOnly(): boolean {
    return this.turnModeValue === 'turn' || (this.turnModeValue === 'both' && this.liveTurn?.ambiguous !== true);
  }

  /**
   * §21.3: with the turn tracked, a direction round the product says which way to turn it ("Ürünü sola çevir: sağ yanı
   * henüz yok"), or, for "İkisi" with an ambiguous turn (`turnWordsOnly`),
   * either ("Sağ yanı henüz yok: etrafından dolaş ya da ürünü sola çevir"). The back and the
   * front name the turn by what faces the camera. Null for walking, a host that does not track the turn (no `turnMode` in
   * its signals), a close-up, the top or the bottom and other prompts.
   */
  private turnLine(step: ShotStep, prompt: string): string | null {
    if (this.turnModeValue === 'walk' || !this.signals?.turnMode || (prompt !== 'left' && prompt !== 'right') || step.role !== 'view') return null;
    const { t } = this.deps;
    const side = 'side' in this.request ? this.request.side : null;
    const horizontal = isHorizontal(side) ? side : null;
    // §22.5 W2.2: the words say where the front should point, so the side asked chooses them (turnAction).
    const action = turnAction(side, prompt);
    const missing = horizontal !== null && this.coverage.missingSides.includes(horizontal) && !this.retake;
    if (this.turnWordsOnly()) {
      // The action words hold a colon of their own: the reason goes in brackets, or first with a semicolon.
      return missing ? t('objectCapture.guided.turn.turnLine', { action: t(`objectCapture.guided.turn.actions.${action}`), reason: t(`objectCapture.guided.turn.missing.${horizontal}`) })
        : t('objectCapture.guided.turn.reasonLine', { reason: this.why(step).line, action: t(`objectCapture.guided.turn.lower.${action}`) });
    }
    const reason = missing ? t(`objectCapture.guided.turn.missingStart.${horizontal}`) : this.why(step).line;
    return t('objectCapture.guided.turn.bothLine', { reason, action: t(`objectCapture.guided.turn.lower.${action}`) });
  }

  /**
   * OC-12 §23 P1.6: no numbers to the vendor: the progress line under the guidance is empty (it carried "x/24 kare, y/5 yüz";
   * the dial at its end shows the sides seen and missing).
   */
  private progressLine(): string {
    return '';
  }

  /** The line of a phase that is not shooting, with its choice buttons. */
  private phaseLine(): { key: string; line: string; choices: GuidedChoice[] } {
    const { t } = this.deps;
    const choice = (id: string, label: string): GuidedChoice => ({ id, label });
    const chips = () => [...PRODUCT_CAPTURE_TEMPLATES.map((id) => choice(`template:${id}`, t(`objectCapture.guided.templates.${id}`))),
      choice('template:none', t('objectCapture.guided.otherProduct'))];
    switch (this.phaseValue) {
      case 'recognising': return { key: 'recognising', line: t('objectCapture.guided.recognising'), choices: [] };
      case 'proposal': {
        const answer = this.answer!;
        const parts = answer.parts.map((role) => t(`objectCapture.guided.roles.${role}`)).join(', ');
        return { key: 'proposal', line: t('objectCapture.guided.recognised', { product: answer.product, parts }),
          choices: [choice('confirm', t('objectCapture.guided.choices.confirm')), choice('change', t('objectCapture.guided.choices.change'))] };
      }
      case 'choosing':
        return { key: 'choose_template', line: t(this.aiUnreachable ? 'objectCapture.guided.aiUnreachable' : 'objectCapture.guided.chooseTemplate'), choices: chips() };
      case 'finishing': case 'ended':
        return { key: 'finishing', line: t('objectCapture.guided.finishing'), choices: [] };
      default:
        return { key: 'complete', line: t('objectCapture.guided.prompts.complete'), choices: [] };
    }
  }

  /**
   * The diagnostics line for the key shown (only on a change of the key, the shutter phase or the step). Device test 2:
   * with the camera's azimuth, elevation and distance to the (locked) box, the step's target and why it is asked.
   */
  private logPrompt(stepId: string | null, prompt: string, guidance?: Guidance): void {
    const key = `${prompt}|${this.state.phase}|${stepId ?? ''}`;
    if (key === this.lastLogged) return;
    this.lastLogged = key;
    this.recordKey = prompt;
    const fields: Record<string, DiagnosticsValue> = { event: 'prompt', prompt, shutter: this.state.phase, ...(stepId ? { step: stepId } : {}) };
    if (guidance?.pose) {
      fields.azimuth = round(guidance.pose.azimuth, 1);
      fields.elevation = round(guidance.pose.elevation, 1);
      fields.distance = round(guidance.pose.distance, 2);
    }
    if (guidance?.target) {
      if (guidance.target.azimuth !== null) fields.targetAzimuth = guidance.target.azimuth;
      if (guidance.target.elevation !== null) fields.targetElevation = guidance.target.elevation;
      if (guidance.target.distance !== null) fields.targetDistance = round(guidance.target.distance, 2);
    }
    if (stepId) fields.why = this.why(requestStep(this.request)).code;
    this.deps.log?.(fields);
  }

  private send(line: string, choices: GuidedChoice[] = []): void {
    const progress = this.progressLine();
    const shooting = this.phaseValue === 'shooting';
    const shown = shooting && choices.length === 0 ? [...this.modeChoices(), ...this.turnChoices()] : choices;
    const dial = this.dial();
    const key = JSON.stringify([line, progress, shooting, shown, dial]);
    const recorded = JSON.stringify([this.recordKey, line, shown.map((c) => c.id)]);
    if (recorded !== this.lastRecorded) {
      this.lastRecorded = recorded;
      // Review M2: the prompt's key, never its shown line (it can carry the AI's product name).
      this.rec('prompt', { key: this.recordKey, progress, choices: shown.map((c) => c.id), phase: this.phaseValue, shutter: this.state.phase });
    }
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.deps.setLine(line, progress, shooting, shown, dial);
  }

  /**
   * §21.3: the start choice, under the shooting line after "Doğru" until the vendor picks one or the opening ends (then
   * "İkisi" stands): "İkisi" first (the default), "Etrafında dolaşacağım", "Ürünü çevireceğim". The shutter does not wait
   * for it. OC-37: after the opening the choice for a product that stays put remains while a side round it is asked for.
   */
  private modeChoices(): GuidedChoice[] {
    // Only a host that tracks the turn (its signals carry `turnMode`) is offered the choice.
    if (this.modeChosen || !this.sizeConfirmed || !this.signals?.turnMode) return [];
    const { t } = this.deps;
    if (this.templateDecided || this.openingDone >= OPENING.length) {
      // OC-37 §9: under "İkisi" the words name only the turn, so while a side is asked for, a product that cannot be turned keeps its way out.
      const side = 'side' in this.request ? this.request.side : null;
      if (this.turnModeValue !== 'both' || !isHorizontal(side) || !this.coverage.missingSides.includes(side)) return [];
      return [{ id: 'mode:walk', label: t(`objectCapture.guided.turn.modes.${FIXED_PRODUCT_SENTENCES_RELEASED ? 'fixed' : 'walk'}`) }];
    }
    return (['both', 'walk', 'turn'] as const).map((mode) => ({ id: `mode:${mode}`, label: t(`objectCapture.guided.turn.modes.${mode === 'walk' && FIXED_PRODUCT_SENTENCES_RELEASED ? 'fixed' : mode}`) }));
  }

  /**
   * OC-12 §23 P1b: the quarter (or half) turn the current request needs, or null: only in turn mode with the turn tracked
   * and the box locked, for a horizontal side (a view) the product's yaw (`currentYaw`) does not show, with no question open.
   */
  turnAsk(): { side: HorizontalSide; turn: QuarterTurn } | null {
    if (this.turnModeValue !== 'turn' || !this.signals?.turnMode || !this.lockedBox || this.turnQuestion || this.turnPending || this.phaseValue !== 'shooting') return null;
    const side = 'side' in this.request ? this.request.side : null;
    if (!isHorizontal(side)) return null;
    const turn = quarterTurn(side, this.currentYaw());
    return turn ? { side, turn } : null;
  }

  /** P1b: the product's yaw as the phone knows it: the last tap's, else the host's last accepted turn, else 0. */
  private currentYaw(): number {
    return this.expectedYaw ?? this.lastAccepted?.yaw ?? 0;
  }

  /** P1b: "Çevirdim", only while a turn is asked. */
  private turnChoices(): GuidedChoice[] {
    return this.turnAsk() ? [{ id: 'turned', label: this.deps.t('objectCapture.guided.turn.turned') }] : [];
  }

  /** P1b: "Çevirdim": the asked turn into the host's tracker and the phone's yaw; the next still's label is checked. */
  private turned(): void {
    const ask = this.turnAsk();
    if (!ask || this.state.phase === 'capturing') return;
    const base = this.currentYaw();
    const yaw = QUARTER_TURN_YAW[ask.turn];
    this.rec('turn_tap', { side: ask.side, turn: ask.turn, base, yaw, expected: wrapAngle(base + yaw), stills: this.stills.length });
    this.sendTurn(yaw, false, () => {
      this.expectedYaw = wrapAngle(base + yaw);
      this.tap = { side: ask.side, base, yaw, since: this.stills.length, checked: false };
    });
  }

  /** Review I3: the turn into the host's tracker; `apply` runs only when the host takes it (resolves true) for this lock. */
  private sendTurn(yaw: number, replace: boolean, apply: () => void): void {
    const epoch = this.turnEpoch;
    this.turnPending = true;
    this.lastSent = '';
    void (this.deps.setTurned?.(yaw, replace) ?? Promise.resolve(false)).catch(() => false).then((ok) => {
      this.rec('turn_sent', { yaw, replace, ok: ok === true, current: epoch === this.turnEpoch });
      if (epoch !== this.turnEpoch) return;
      this.turnPending = false;
      if (ok === true) apply();
      this.resetDirection('');
      this.lastSent = '';
    });
  }

  /** Review I3: the taps' facts go with the lock (or the mode) they were made under. */
  private clearTurn(): void {
    this.expectedYaw = null;
    this.tap = null;
    this.turnQuestion = false;
    this.turnPending = false;
    this.turnEpoch += 1;
  }

  /** P1b: the answer to "Ne kadar çevirdin?": the yaw from the tap's base again, in the host too. */
  private answerTurn(answer: TurnAnswer): void {
    if (!this.turnQuestion || !this.tap || this.turnPending) return;
    const tap = this.tap;
    const yaw = TURN_ANSWER_YAW[answer];
    this.rec('turn_chip', { answer, side: tap.side, base: tap.base, tapped: tap.yaw, yaw, expected: wrapAngle(tap.base + yaw) });
    this.sendTurn(yaw, true, () => {
      this.turnQuestion = false;
      this.expectedYaw = wrapAngle(tap.base + yaw);
      // Review I2: an answer other than the tap takes back what the false accept credited: the stills since the tap keep
      // only their labels (their azimuth unknown), so the side the tap implied is asked again.
      if (Math.abs(wrapAngle(yaw - tap.yaw)) > 1e-6) {
        for (const still of this.stills.slice(tap.since)) {
          if (still.azimuthKnown === false) continue;
          still.azimuthKnown = false;
          this.writeLabel(still);
        }
        if (this.phaseValue === 'shooting' && this.pendingGuide === null) this.advance();
        else this.deps.onProgress?.(this.coverage);
      }
    });
  }

  /**
   * P1b: the first still after a tap is checked against the side the tap implied: a label (the AI's when sure, else the
   * phone's) naming another horizontal side opens the question.
   */
  private checkTap(still: Still, final: boolean): void {
    if (!still.afterTap || !this.tap || this.tap.checked) return;
    const label = stillLabel(still, this.aiLeftRight());
    const disagrees = isHorizontal(label.face) && label.face !== still.afterTap;
    // The phone's label checks at once; an agreeing one waits for the AI's face (`final`), which may still disagree.
    if (disagrees || (final && isHorizontal(label.face))) this.tap.checked = true;
    if (disagrees) { this.turnQuestion = true; this.lastSent = ''; }
    // Review I3: an accepted still that agrees with the tap: the host's accepted turn leads again.
    else if (this.tap.checked && still.turn?.accepted === true && still.turn.ambiguous !== true) this.expectedYaw = null;
  }

  /** §21.3: the dial from the coverage: a side seen is filled, one still required outlined, one not required (skipped, against a wall) off. */
  dial(): DialState {
    const cov = this.coverage;
    const { t } = this.deps;
    const state = (side: DialSide) => (cov.sidesSeen.includes(side) ? 'seen' : cov.requiredSides.includes(side) ? 'missing' : 'off') as DialState[DialSide];
    const states = Object.fromEntries(DIAL_SIDES.map((side) => [side, state(side)])) as Record<DialSide, DialState[DialSide]>;
    const names = (wanted: DialState[DialSide]) => DIAL_SIDES.filter((side) => states[side] === wanted).map((side) => t(`objectCapture.guided.dial.sides.${side}`)).join(', ');
    const seen = names('seen'), missing = names('missing');
    const label = t('objectCapture.guided.dial.label', { seen: seen || t('objectCapture.guided.dial.none'), missing: missing || t('objectCapture.guided.dial.none') });
    return { ...states, label };
  }

  /** P2.5: one recorder event (fire and forget). */
  private rec(event: string, fields: RecordFields): void {
    try { this.deps.record?.(event, fields); } catch { /* fire and forget */ }
  }

  /** Shows the current phase's line (and logs its key) when not shooting. */
  private showPhase(): void {
    const shown = this.phaseLine();
    this.logPrompt(null, shown.key);
    this.send(shown.line, shown.choices);
  }

  // MARK: - Signals

  onSignals(body: unknown): void {
    const raw = parseSignals(body);
    if (!raw) return;
    // "Tekrar dene" after an ARKit failure starts a new session in a new world frame.
    if (typeof raw.segment === 'number') {
      if (this.segment !== null && raw.segment !== this.segment) this.newWorld();
      this.segment = raw.segment;
    }
    // OC-12 §12 I4: a failed card's append is walked round the product. P2 review B2: the host's mode is the whole
    // capture's `captureMode`, so it is put in the append's own mode ("both" keeps a turned capture's fusion and still gives
    // walk directions; "walk" only for a walked capture), once, and marked so only when the host took it.
    const appendMode = this.turnModeValue;
    if (this.start.appendStills !== undefined && !this.walkForced && !this.walkPending && raw.turnMode && raw.turnMode !== appendMode) {
      this.walkPending = true;
      void (this.deps.setTurnMode?.(appendMode) ?? Promise.resolve(false)).catch(() => false)
        .then((ok) => { if (ok) this.walkForced = true; })
        .finally(() => { this.walkPending = false; });
    }
    if (raw.box?.source === 'confirmed' || raw.measure === 'confirmed') {
      this.sizeConfirmed = true;
      if (raw.box?.source === 'confirmed') this.confirmedSize = { ...raw.box.size };
    }
    // Device test 2: from "Doğru" on the box is locked; the live one may jump (0.38×0.51 → 0.10×0.34 → 0.81×0.30 m on the
    // phone) and is used only by the host for framing.
    // No box from the host (a new tap, a retry, "Yeniden ölç") ends the lock; the next box is locked again.
    const restartedTurn = raw.turnGeneration !== undefined && this.turnGeneration !== null && raw.turnGeneration !== this.turnGeneration;
    if (raw.turnGeneration !== undefined) this.turnGeneration = raw.turnGeneration;
    if (!raw.box || restartedTurn) { this.lockedBox = null; this.lastAccepted = null; this.clearTurn(); }
    if (this.sizeConfirmed && !this.lockedBox && raw.box) {
      // §21.3: the host's box is turned with the product; the lock is the box as locked (the turn taken back off).
      const back = raw.turn ? { yaw: -raw.turn.yaw, shiftX: -raw.turn.shiftX, shiftZ: -raw.turn.shiftZ } : null;
      const base = back ? turnedBox(raw.box, { yaw: back.yaw, shiftX: 0, shiftZ: 0 }) : raw.box;
      this.lockedBox = { ...base, centre: back ? [base.centre[0] + back.shiftX, base.centre[1], base.centre[2] + back.shiftZ] : [...base.centre] as [number, number, number] };
      // Review I6: the bottom's reach is decided from this lock (a live box before it decides nothing).
      this.bottomReach(this.lockedBox);
    }
    this.liveTurn = raw.turn ?? null;
    if (raw.turn && !raw.turn.lost) this.lastAccepted = { yaw: raw.turn.yaw, shiftX: raw.turn.shiftX, shiftZ: raw.turn.shiftZ };
    // Flow v3 review follow-up (a safe default the owner may change): under "İkisi" an ambiguous live alignment (a
    // symmetric footprint) is taken as walking: the lock as it stands, the world azimuth to it.
    const walkLike = this.turnMode === 'walk' || (this.turnMode === 'both' && raw.turn?.ambiguous === true);
    const signals = this.lockedBox ? this.withLockedBox(raw, walkLike ? this.lockedBox : turnedBox(this.lockedBox, raw.turn)) : raw;
    this.signals = signals;
    // The box is the host's: none while it is not found (after a retry, a tap or "Yeniden ölç"), so no still is posed
    // against an old one.
    this.box = signals.box;
    if (this.box) this.fillPoses();
    // A resumed draft past its opening without a confirmed template is named as soon as the capture runs.
    if (this.phaseValue === 'shooting' && !this.templateDecided && this.openingDone >= OPENING.length && this.countingViews() >= 2) {
      this.startRecognise();
    }
    // A guidance answer not in within its time: the rules decide (and may end the capture).
    this.expireGuide();
    const now = this.deps.now();
    if (this.phaseValue !== 'shooting') { this.lastTick = null; this.showPhase(); return; }
    const step = requestStep(this.request);
    const key = JSON.stringify(this.request);
    if (key !== this.latchKey) this.resetDirection(key);
    const azimuthKnown = this.liveAzimuthKnown();
    let guidance = guide(step, signals, this.sizeAccepted, { latch: this.latch, azimuthKnown });
    // The shutter waits while the guidance call is out (its answer may change the next view), and after a failed still.
    // P1b: while a quarter turn is asked (before "Çevirdim") or "Ne kadar çevirdin?" is open, the vendor's hands are on
    // the product: neither the auto-shutter nor the 20 s count runs.
    const turning = this.turnQuestion || this.turnPending || this.turnAsk() !== null;
    const waiting = this.pendingGuide !== null && now < this.pendingGuide.until;
    // The 20 s count runs only while the vendor is being directed to this target (tracking, light, a box, no measure
    // lines, no question, no still in flight).
    const directed = guidance.gates.box && guidance.gates.tracking && guidance.gates.light && signals.measure !== 'measuring'
      && guidance.prompt !== 'size_check' && (this.state.phase === 'ready' || this.state.phase === 'holding') && !waiting && !turning;
    if (directed && this.lastTick !== null) this.directedMs += Math.min(MAX_TICK_MS, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    const fallback = this.directedMs >= TARGET_FALLBACK_MS;
    this.poseOnTarget = guidance.gates.distance && guidance.gates.azimuth && guidance.gates.elevation;
    if (fallback) guidance = guide(step, signals, this.sizeAccepted, { latch: this.latch, waivePose: true, azimuthKnown });
    this.latch = latchOf(guidance, step);
    // §23 P1.4: a pose an earlier still already shows does not fire the auto-shutter (nor the 20 s fallback); a press does.
    const novel = this.novel(step, signals.pose, azimuthKnown);
    const held = guidance.ready && !novel && !this.autoDisarmed && !waiting && !turning && this.state.phase !== 'capturing';
    if (held !== this.noveltyHeld) {
      this.noveltyHeld = held;
      if (held) this.rec('shutter', { decision: 'novelty_block', step: step.id, request: this.request });
    }
    const next = shutter(this.state, { type: 'signals', ready: guidance.ready && novel && !this.autoDisarmed && !waiting && !turning, now });
    this.state = next.state;
    if (next.fire) this.fire(step, next.fire.auto);
    this.lastPrompt = guidance.prompt;
    if (this.turnQuestion && this.state.phase !== 'capturing') {
      // P1b: the still's face disagrees with the side the tap implied: the vendor says how far the product was turned.
      this.logPrompt(step.id, guidance.prompt, guidance);
      this.send(this.deps.t('objectCapture.guided.turn.question'), TURN_ANSWERS.map((a) => ({ id: `turnfix:${a}`, label: this.deps.t(`objectCapture.guided.turn.answers.${a}`) })));
      return;
    }
    if (this.failure && now < this.failure.until && this.state.phase !== 'capturing') {
      this.logPrompt(step.id, 'still_failed', guidance);
      this.send(this.line(step, 'still_failed', this.failure.code));
      return;
    }
    const prompt = promptFor(guidance, this.state);
    let shown: PromptKey | 'press_shutter' | 'blurred' | 'shoot_here' = (this.autoDisarmed || !novel) && prompt === 'hold' && guidance.ready
      ? 'press_shutter' : prompt;
    // Device test 2: past 20 s the target is shot from where the camera is (§23 P1.4: not at a pose already shot).
    if (fallback && novel && (shown === 'hold' || shown === 'press_shutter')) shown = 'shoot_here';
    if (now < this.blurredUntil && this.state.phase !== 'capturing' && this.state.phase !== 'stored' && prompt !== 'measure') shown = 'blurred';
    // Device test 2: a direction stays at least 1.5 s before another direction replaces it.
    if (DIRECTION_PROMPTS.has(shown as PromptKey) || (this.shown.prompt !== null && DIRECTION_PROMPTS.has(this.shown.prompt))) {
      this.shown = steadyPrompt(this.shown, shown as PromptKey, now);
      if (DIRECTION_PROMPTS.has(this.shown.prompt!)) shown = this.shown.prompt!;
    } else this.shown = NO_PROMPT;
    // §22.5 W2.3/W2.4: the AI's own lines, checked against the line that would show (no new prompt key for the
    // diagnostics: the native list would drop the line).
    // §23 P1.4: a request just dropped says so for DROPPED_LINE_MS (after the shutter's own lines; the diagnostics keep the
    // guidance's key: the native list has no word for it).
    if (now < this.droppedUntil && this.state.phase !== 'capturing' && this.state.phase !== 'stored' && !AI_LINE_BLOCKED.has(shown)) {
      this.logPrompt(step.id, shown, guidance);
      this.send(this.line(step, 'dropped'));
      return;
    }
    const aiText = this.aiText(now, shown, waiting);
    if (aiText !== null) { this.send(aiText); return; }
    this.logPrompt(step.id, shown, guidance);
    if (prompt === 'size_check' && signals.box && this.deps.declared) {
      // §19: the question shows both sizes and the difference, so the vendor can tell a wrong box from a wrong size.
      this.send(`${this.why(step).line}: ${this.deps.t('objectCapture.guided.prompts.size_check_numbers', sizeCheckNumbers(signals.box.size, this.deps.declared))}`);
      return;
    }
    this.send(this.line(step, shown));
  }

  /**
   * The signals against the locked box: its centre, size and turn; the camera's pose from its world position when the host
   * sends it (else the host's, which a current host computes against the same locked box); the live box kept as `liveBox`.
   */
  private withLockedBox(raw: CaptureSignals, locked: SignalBox): CaptureSignals {
    const pose = raw.camera ? poseFromPosition(raw.camera, locked) : raw.pose;
    return { ...raw, box: locked, liveBox: raw.liveBox ?? (raw.box && raw.box !== locked ? raw.box : null), pose: pose ?? null, aim: raw.aim };
  }

  /** A new request: the latches, the shown direction and the 20 s count start afresh. */
  private resetDirection(key: string): void {
    this.poseOnTarget = false;
    this.latchKey = key;
    this.latch = NO_LATCH;
    this.shown = NO_PROMPT;
    this.directedMs = 0;
    this.lastTick = null;
  }

  /**
   * Resumed stills get their pose once the box is known again (the world frame is the draft's after relocalisation).
   * OC-14 Finding B: a walk-mode resume or append (segment > 0) whose box did not keep the capture's front (anything but
   * `frontSource: 'prior'`: the viewer's front, an older host, a live box before the lock) would relabel every earlier
   * still in a new front: its resumed stills are kept as an earlier epoch's (their stored labels, no pose). With the prior
   * front (`prior`) they are posed as before.
   */
  private fillPoses(): void {
    if (!this.box) return;
    const keepLabels = this.turnModeValue === 'walk' && (this.segment ?? 0) > 0 && this.box.frontSource !== 'prior';
    for (const still of this.stills) {
      // Flow v3 review (finding 3): a still of an earlier turn epoch is never posed against this lock (it has no transform).
      if (still.pose !== null || !still.transform || still.earlierEpoch) continue;
      if (keepLabels && still.resumed) {
        still.earlierEpoch = true;
        still.transform = null;
        still.azimuthKnown = false;
        still.storedFace = still.keptFace ?? null;
        continue;
      }
      still.pose = poseFromTransform(still.transform, this.box);
      this.writeLabel(still);
    }
  }

  /**
   * §21.3: the box a new still is posed against and whether its azimuth is known:
   * - walking (or a host without the turn, or before the lock): the box in use, known;
   * - with the turn tracked: the lock turned by the still's own alignment when it was accepted; without one, by the live
   *   turn unless that is lost; an alignment that was refused (or ambiguous) leaves the azimuth unknown (the AI's face
   *   decides) and (flow v3 review, finding 5) poses the still against the last accepted turn, never the refused one.
   */
  private stillBox(turn: StillTurn | null): { box: SignalBox | null; known: boolean } {
    const tracking = this.turnModeValue !== 'walk' && this.lockedBox !== null && (turn !== null || this.liveTurn !== null);
    if (!tracking || !this.lockedBox) return { box: this.box, known: true };
    if (turn && turn.accepted && turn.ambiguous !== true) {
      this.lastAccepted = { yaw: turn.yaw, shiftX: turn.shiftX, shiftZ: turn.shiftZ };
      return { box: turnedBox(this.lockedBox, turn), known: true };
    }
    // Flow v3 review follow-up: under "İkisi" an ambiguous alignment falls back to the walk assumption (the world azimuth
    // to the lock, known); in "turn" it stays unknown (the AI's face decides). No productYaw either way (the host's).
    const ambiguous = turn ? turn.ambiguous === true : this.liveTurn?.ambiguous === true;
    if (ambiguous && this.turnModeValue === 'both') return { box: this.lockedBox, known: true };
    if (turn) return { box: turnedBox(this.lockedBox, this.lastAccepted), known: false };
    const live = this.liveTurn!;
    return { box: turnedBox(this.lockedBox, live), known: !live.lost };
  }

  /**
   * §21.2: the still's label into its manifest frame when it changed (the AI's face replaces the phone's estimate and back),
   * with a diagnostics line: the frame, the face, where it came from and the AI's confidence.
   */
  private writeLabel(still: Still): void {
    const label = stillLabel(still, this.aiLeftRight());
    const key = labelKey(label);
    if (still.written === key) return;
    still.written = key;
    // §23 P1.7 (P1 follow-up 3): every AI face, the bottom included, is written (and logged) as it is.
    const frame = manifestFace(label);
    this.decided.set(still.index, { index: still.index, face: frame.face, faceConfidence: frame.confidence });
    void (this.deps.setFrameLabel?.(still.index, frame.face, frame.confidence) ?? Promise.resolve(false)).catch(() => false);
    this.deps.log?.({ event: 'label', frame: still.index, face: frame.face, labelSource: label.source,
      ...(frame.confidence !== null ? { faceConfidence: round(frame.confidence, 3) } : {}) });
  }

  /**
   * A new ARKit session: the old world's box goes, the stills so far leave the size window (their depth boxes were
   * measured in the old world) and a still not posed yet is never posed against the new world's box.
   */
  private newWorld(): void {
    this.box = null;
    this.lockedBox = null;
    this.lastAccepted = null;
    this.clearTurn();
    this.resetDirection('');
    for (const still of this.stills) {
      still.measuredSize = null;
      if (still.pose === null) still.transform = null;
    }
  }

  /**
   * §23 P1.1: whether the live pose's azimuth is known, as `stillBox` decides it for a still without its own alignment:
   * walking (or no turn tracked) yes; an ambiguous live turn under "İkisi" yes (the walk assumption); else not when lost.
   */
  private liveAzimuthKnown(): boolean {
    const tracking = this.turnModeValue !== 'walk' && this.lockedBox !== null && this.liveTurn !== null;
    if (!tracking) return true;
    if (this.liveTurn!.ambiguous === true && this.turnModeValue === 'both') return true;
    return !this.liveTurn!.lost;
  }

  /**
   * §23 P1.4: whether a view pose is new: not within NOVELTY_ANGLE_DEG and NOVELTY_DISTANCE_M of an earlier view still
   * that counts (a blurred still never blocks its retake). Poses are compared in the product frame and only when both
   * azimuths are known; with the live azimuth unknown the phone cannot tell, and the pose counts as new (the drop rule
   * bounds the repeats). A close-up is always new.
   */
  private novel(step: ShotStep, pose: CaptureSignals['pose'], azimuthKnown: boolean): boolean {
    if (step.role !== 'view' || !pose || !azimuthKnown) return true;
    // Review I7: only an earlier still that credited something blocks (a still that showed nothing never stops a retry).
    return !this.stills.some((s) => s.role === 'view' && stillCounts(s) && s.pose !== null && s.azimuthKnown !== false && !s.earlierEpoch
      && sidesOfStill(s, this.start.bottomVisible, this.aiLeftRight()).length > 0 && Math.abs(s.pose.distance - pose.distance) <= NOVELTY_DISTANCE_M && poseAngle(s.pose, pose) <= NOVELTY_ANGLE_DEG);
  }

  /**
   * §23 P1.3: a required bottom no pose can reach (a box centre too low to shoot from under it) is dropped, never asked.
   * Review I6: decided from each locked box (its size confirmed), not sticky: a later lock that can reach it asks it again
   * (unless its misses dropped it).
   */
  private bottomReach(box: SignalBox): void {
    if (!this.start.bottomVisible) return;
    const bottom: CoverageRequest = { side: 'bottom' };
    const step = requestStep(bottom);
    const unreachable = floorClampedTarget(step.elevation!, stepDistance(step, box.size)!, box.centre[1] - box.floorY) === null;
    if (unreachable === this.bottomUnreachable) return;
    this.bottomUnreachable = unreachable;
    const isDropped = this.dropped.some((r) => sameRequest(r, bottom));
    if (unreachable && !isDropped) {
      this.dropped = [...this.dropped, bottom];
      this.noteDropped();
      if (sameRequest(this.request, bottom) && this.phaseValue === 'shooting' && this.pendingGuide === null) this.advance();
    } else if (!unreachable && isDropped && (this.misses.get(JSON.stringify(bottom)) ?? 0) < MAX_REQUEST_SHOTS) {
      this.dropped = this.dropped.filter((r) => !sameRequest(r, bottom));
      this.noteDropped(true);
    }
  }

  /**
   * §23 P1.4: every settled still of this run counts once against the request it was shot for (by the auto-shutter, the
   * 20 s fallback or a press): a still that counts and leaves its missing side or part missing is a miss. The first miss
   * puts the request after the fresh ones (`tried`); MAX_REQUEST_SHOTS misses drop it, with its line, so no request is
   * asked a third time. A blurred still is a retake, not a miss.
   */
  private countShots(cov: Coverage): void {
    const now = this.deps.now();
    for (const still of this.stills) {
      if (still.evaluated) continue;
      // Review M3: a guidance call's label may still land: the miss waits for it (or for the end of the wait).
      if (still.labelUntil !== undefined && now < still.labelUntil) continue;
      still.evaluated = true;
      const request = still.request;
      // P1 follow-up 1: a still shot far from the request's target (a press elsewhere) is never its miss.
      if (!request || 'opening' in request || !stillCounts(still) || still.shotFor === false) continue;
      // OC-14 §4: the card's side counts its misses as a missing side does (P1.4: dropped after the second).
      const missing = 'side' in request ? cov.missingSides.includes(request.side) || sameRequest(this.appendAsk(), request)
        : cov.missingParts.includes(request.part);
      if (!missing) continue;
      if (!this.tried.some((t) => sameRequest(t, request))) this.tried = [...this.tried, request];
      const key = JSON.stringify(request);
      const misses = (this.misses.get(key) ?? 0) + 1;
      this.misses.set(key, misses);
      if (misses >= MAX_REQUEST_SHOTS && !this.dropped.some((d) => sameRequest(d, request))) {
        this.dropped = [...this.dropped, request];
        this.rec('shutter', { decision: 'drop', request, misses, still: still.index });
        this.droppedUntil = this.deps.now() + DROPPED_LINE_MS;
        this.noteDropped();
      }
    }
  }

  /** P1 follow-up 2: the dropped sides into the manifest's `droppedRequests` (never `declaredUnseen`: "against a wall"). */
  private noteDropped(always = false): void {
    const sides = this.dropped.flatMap((r) => ('side' in r ? [r.side] : []));
    if (sides.length > 0 || always) void (this.deps.setDropped?.(sides) ?? Promise.resolve(false)).catch(() => false);
  }

  private countingViews(): number {
    return this.stills.filter((s) => s.role === 'view' && stillCounts(s)).length;
  }

  // MARK: - Actions

  onAction(action: GuidedAction, detail?: GuidedActionDetail): void {
    this.rec('action', { action, ...(detail?.id ? { id: detail.id } : {}), ...(detail?.size ? { size: { ...detail.size } } : {}), phase: this.phaseValue });
    // A new tap: the host finds the box again (and locks it again with a confirmed size); so does JS.
    if (action === 'productPicked') { this.sizeAccepted = false; this.lockedBox = null; this.lastAccepted = null; this.clearTurn(); this.resetDirection(''); return; }
    if (action === 'sizeConfirmed') {
      if (detail?.size) { this.confirmedSize = { ...detail.size }; this.sizeConfirmed = true; }
      return;
    }
    if (action === 'choice') { if (detail?.id) this.choose(detail.id); return; }
    if (this.phaseValue !== 'shooting') return;
    if (action === 'notShot') {
      if (this.state.phase === 'capturing') return;
      this.skip(this.request);
      return;
    }
    // The shutter answers the size question while it is asked (no dialog in the native host yet).
    if (this.lastPrompt === 'size_check') { this.sizeAccepted = true; return; }
    // No still while the AR measure lines wait for "Doğru".
    if (this.lastPrompt === 'measure') return;
    const next = shutter(this.state, { type: 'manual', now: this.deps.now() });
    this.state = next.state;
    if (next.fire) {
      // The vendor's own press answers the failed still: its line goes and the auto-shutter is armed again.
      this.failure = null;
      this.autoDisarmed = false;
      this.fire(requestStep(this.request), false);
    }
  }

  /** "Çekilmedi": the current request is not shot. A side or part is no longer required; the manifest labels a side. */
  private skip(request: CoverageRequest): void {
    if ('opening' in request) this.openingDone = OPENING.length;
    else if ('side' in request) {
      if (this.openingDone < OPENING.length && request.side === 'front') this.openingDone = 1;
      if (!this.skippedSides.includes(request.side)) this.skippedSides = [...this.skippedSides, request.side];
      void this.deps.setNotShot(notShotTargetsOf(this.skippedSides)).catch(() => undefined);
      void this.deps.setUnseen?.([...this.skippedSides]).catch(() => false);
    } else if (!this.skippedParts.includes(request.part)) this.skippedParts = [...this.skippedParts, request.part];
    this.state = SHUTTER_START;
    this.stepChanged();
    this.advance();
  }

  private choose(id: string): void {
    if (id === 'turned') { this.turned(); return; }
    if (id.startsWith('turnfix:')) {
      const answer = id.slice('turnfix:'.length);
      if ((TURN_ANSWERS as readonly string[]).includes(answer)) this.answerTurn(answer as TurnAnswer);
      return;
    }
    if (id.startsWith('mode:')) {
      const mode = id.slice('mode:'.length);
      if (mode !== 'walk' && mode !== 'turn' && mode !== 'both') return;
      if (mode !== this.turnModeValue) this.clearTurn();
      this.turnModeValue = mode;
      this.modeChosen = true;
      void (this.deps.setTurnMode?.(mode) ?? Promise.resolve(false)).catch(() => false);
      this.lastSent = '';
      return;
    }
    if (id === 'confirm' && this.phaseValue === 'proposal' && this.answer && this.answer.template !== 'none') {
      this.confirmTemplate(this.answer.template, this.answer.parts);
    } else if (id === 'change' && this.phaseValue === 'proposal') {
      this.phaseValue = 'choosing';
      this.showPhase();
    } else if (id.startsWith('template:') && this.phaseValue === 'choosing') {
      const chosen = id.slice('template:'.length);
      // OC-14 template optional: "Başka bir ürün" goes on without a template (with the AI's parts when it named some).
      if (chosen === 'none') this.confirmNoTemplate(this.answer?.parts ?? null);
      else if ((PRODUCT_CAPTURE_TEMPLATES as readonly string[]).includes(chosen)) {
        // The AI's parts stand when the vendor picks the template it named; another template brings its own parts.
        const parts = this.answer && this.answer.template === chosen ? this.answer.parts : null;
        this.confirmTemplate(chosen as ProductCaptureTemplateId, parts);
      }
    }
  }

  private confirmTemplate(templateId: ProductCaptureTemplateId, parts: readonly string[] | null): void {
    this.templateId = templateId;
    this.templateConfirmed = true;
    this.aiParts = parts && parts.length > 0 ? [...parts] : null;
    void (this.deps.setTemplate?.(templateId) ?? Promise.resolve(false)).catch(() => false);
    this.phaseValue = 'shooting';
    // The shutter starts afresh (its last phase was the opening's stored still).
    this.state = SHUTTER_START;
    this.stepChanged();
    this.advance();
  }

  /**
   * OC-14 template optional: the capture goes on without a template on the generic coverage loop (front, both sides, the
   * back, the top), with the AI's parts when it named some. The header keeps its placeholder `templateId` unconfirmed.
   */
  private confirmNoTemplate(parts: readonly string[] | null): void {
    this.templateNone = true;
    this.aiParts = parts && parts.length > 0 ? [...parts] : null;
    void (this.deps.setNoTemplate?.() ?? Promise.resolve(false)).catch(() => false);
    this.phaseValue = 'shooting';
    this.state = SHUTTER_START;
    this.stepChanged();
    this.advance();
  }

  /** A new request (stored or not shot): the auto-shutter is armed again. */
  private stepChanged(): void { this.autoDisarmed = false; this.failure = null; }

  // MARK: - Stills

  /** One still for the current request. */
  private fire(step: ShotStep, auto: boolean): void {
    const request = this.request;
    // P1 follow-up 1: auto (the predicate held, or the 20 s fallback for this request) or a press on the target.
    // Review I7: a press while this request's 20 s fallback is armed is a shot of it too (the fallback would have fired).
    const shotFor = auto || this.poseOnTarget || this.directedMs >= TARGET_FALLBACK_MS;
    this.rec('shutter', { decision: auto ? (this.directedMs >= TARGET_FALLBACK_MS ? 'fallback' : 'auto') : 'press', step: step.id,
      target: step.target, role: step.role, request, shotFor, directedMs: this.directedMs, stills: this.stills.length });
    // §21.2: the target stays the plan's, also for a still shot "from here" after 20 s or by a press: its face label (from
    // the AI or its pose) says what it shows.
    this.deps.capture({ target: step.target, role: step.role, part: step.part, auto }).then((value) => {
      this.state = shutter(this.state, { type: 'stored', now: this.deps.now() }).state;
      this.stepChanged();
      this.stored(value as Partial<GuidedStill> | null, step, request, shotFor);
    }, (error: unknown) => {
      // OC-12 §19: the capture goes on; the line shows the reason's code and the auto-shutter waits for the vendor.
      const now = this.deps.now();
      this.state = shutter(this.state, { type: 'failed', now }).state;
      const code = guidedErrorCode(error, 'CAPTURE_FAILED');
      this.failure = { code, until: now + STILL_FAILED_LINE_MS };
      this.autoDisarmed = true;
      this.deps.log?.({ event: 'stillFailed', code, step: step.id });
      this.rec('shutter', { decision: 'failed', code, step: step.id });
      this.send(this.line(step, 'still_failed', code));
    });
  }

  private stored(value: Partial<GuidedStill> | null, step: ShotStep, request: CoverageRequest, shotFor = true): void {
    const result = value ?? {};
    // §22.5 W2.3: the last answer's line is about the last still; a new one replaces it.
    this.aiLine = null;
    const transform = Array.isArray(result.transform) && result.transform.length === 16 ? result.transform : null;
    const turn = result.turn ?? null;
    const posed = this.stillBox(turn);
    const pose = transform && posed.box ? poseFromTransform(transform, posed.box) : (this.signals?.pose ?? null);
    const margin = typeof result.maskMargin === 'number' ? result.maskMargin : null;
    const still: Still = {
      index: Number.isInteger(result.index) ? result.index! : this.stills.length,
      role: step.role,
      sharpness: typeof result.sharpness === 'number' ? result.sharpness : (this.signals?.sharpness ?? 0),
      maskInside: margin !== null ? margin > 0 : result.mask === true,
      pose, measuredSize: result.measuredSize ?? this.signals?.measuredSize ?? null, transform, hasMask: result.mask === true, request,
      turn, azimuthKnown: posed.known, shotFor,
    };
    // P1b: the first still after a tap is checked against the side it implied (its phone label now, its AI face later).
    if (this.tap && !this.tap.checked && isHorizontal(this.tap.side)) still.afterTap = this.tap.side;
    this.rec('still', { index: still.index, target: result.target ?? step.target, role: step.role, request, shotFor, transform,
      turn, sharpness: still.sharpness, maskMargin: margin, mask: result.mask === true, depth: result.depth === true,
      measuredSize: still.measuredSize, afterTap: still.afterTap ?? null, expectedYaw: this.expectedYaw });
    this.stills.push(still);
    // §21.2: the still is labelled at once (the phone's estimate; the AI's face replaces it when it comes).
    this.writeLabel(still);
    this.checkTap(still, false);
    this.storedThisRun += 1;
    // §23 P1.4: the opening's stills are never counted against a request (the opening has its own rule).
    if (!this.templateDecided) still.evaluated = true;
    // The next target (or this one again after a still that did not count) is directed afresh.
    this.resetDirection('');
    const counts = stillCounts(still);
    if (!counts) this.blurredUntil = this.deps.now() + BLURRED_LINE_MS;
    // The opening's request is done with a still that counts.
    if (this.openingDone < OPENING.length && counts && JSON.stringify(request) === JSON.stringify(OPENING[this.openingDone])) this.openingDone += 1;
    if (!this.templateDecided) {
      // The cap holds before the template is confirmed too (advance ends the capture there).
      if (!this.coverage.capped && this.openingDone >= OPENING.length && this.countingViews() >= 2) { this.startRecognise(); return; }
      this.advance(still);
      return;
    }
    // A call still out for an earlier still (a manual press while it waits): this one goes by the rules, and the earlier
    // answer still decides (it may judge that still blurred). A call past its time no longer counts.
    const out = this.pendingGuide !== null && this.deps.now() <= this.pendingGuide.until;
    if (!out) this.pendingGuide = null;
    if (counts && this.deps.guideAi && this.deps.aiImage && !this.aiOff && !out) {
      if (still.hasMask) { this.startGuide(still, request); return; }
      // CLO (c): no product mask, no crop of the product: no call, the rules choose.
      this.deps.log?.({ event: 'ai', kind: 'guide', ok: false, ms: 0, code: 'NO_MASK' });
    }
    this.advance(still);
  }

  /**
   * The rules' next request (the opening first, while the template is not confirmed). Null when nothing is left to ask
   * (the stop rule holds, or §23 P1.4 every missing side and part was dropped).
   */
  private ruleNext(last: Still | null = null): CoverageRequest | null {
    if (!this.templateDecided && this.openingDone < OPENING.length) {
      if (last && !stillCounts(last)) return this.request;
      const next = OPENING[this.openingDone]!;
      if ('side' in next && this.skippedSides.includes(next.side)) return OPENING[1]!;
      return next;
    }
    return nextRequest(this.coverage, { azimuth: this.signals?.pose?.azimuth ?? null, last, lastRequest: this.request, tried: this.tried,
      dropped: this.dropped });
  }

  /**
   * After a still, a skip or a guidance answer: the cap (also before the template is confirmed), the stop rule, else the
   * next request. While a guidance answer is out neither ends the capture: it may judge the still blurred.
   */
  private advance(last: Still | null = null, next: CoverageRequest | null = null): void {
    const waiting = this.pendingGuide !== null;
    // §23 P1.4: the stills settled now count against their requests (a dropped request leaves the required ones).
    if (!waiting && this.templateDecided) this.countShots(this.coverage);
    const cov = this.coverage;
    this.deps.onProgress?.(cov);
    if (!waiting && cov.capped) { this.finish(cov, true); return; }
    // An appended capture (one more still) never ends before a new still is stored; §12 I4: a failed card's append not
    // before its N new stills.
    const appendLeft = this.storedThisRun < Math.max(1, this.start.appendStills ?? 1);
    // OC-14 §4: nor while the card's side is still asked (the two-miss rule ends it).
    if (!waiting && this.templateDecided && cov.done && !appendLeft && this.appendAsk() === null) { this.finish(cov, false); return; }
    // OC-14 §4: a walk-mode append from the card asks the card's side while it is not counted for or dropped.
    const asked = this.appendAsk();
    // The AI's advice only while the request it names is still one to ask (P1.5: not dropped since).
    const advice = asked === null && next !== null && !this.dropped.some((d) => sameRequest(d, next)) ? next : null;
    const rules = asked ?? advice ?? this.ruleNext(last);
    if (rules === null) {
      // Nothing left to ask: a done capture waits for its new still (an append), else (everything dropped) it ends.
      const waitsForAppend = this.start.appendStills !== undefined && appendLeft;
      if (!cov.done && !waiting && this.templateDecided && !waitsForAppend) { this.finish(cov, cov.missingSides.length > 0); return; }
      // §12 I4: an append's new stills walk round the product (front, right, left, back; not a dropped side).
      if (this.start.appendStills !== undefined) this.request = this.appendRequest();
      else if (cov.done) this.request = { side: 'front' };
    } else this.request = rules;
    this.fromAi = advice !== null;
    // The last still did not count and its own request is asked again.
    this.retake = last !== null && !stillCounts(last) && !!last.request && sameRequest(last.request, this.request);
  }

  /**
   * OC-14 §4: the card's side (`appendSide`) for a walk-mode append from the card (not the failed card's `appendStills`)
   * while it is not dropped and no still of this run counts for it; else null.
   */
  private appendAsk(): CoverageRequest | null {
    const side = this.start.appendSide;
    if (!side || this.start.appendStills !== undefined || this.turnModeValue !== 'walk') return null;
    if (this.dropped.some((d) => sameRequest(d, { side }))) return null;
    const counted = this.stills.some((s) => !s.resumed && sidesOfStill(s, this.start.bottomVisible, this.aiLeftRight()).includes(side));
    return counted ? null : { side };
  }

  /** OC-12 §12 I4: the next side an append's new still is shot from (round the product, skipping dropped sides). */
  private appendRequest(): CoverageRequest {
    const round = (['front', 'right', 'left', 'back'] as const).filter((side) => !this.dropped.some((d) => sameRequest(d, { side })));
    return round.length > 0 ? { side: round[this.storedThisRun % round.length]! } : { side: 'front' };
  }

  private finish(cov: Coverage, capped: boolean): void {
    this.phaseValue = 'finishing';
    if (capped && cov.missingSides.length > 0) {
      // §20.2: at the cap, whatever is missing is labelled not shot.
      const unseen = [...new Set([...this.skippedSides, ...cov.missingSides])];
      void this.deps.setNotShot(notShotTargetsOf(unseen)).catch(() => undefined);
      void this.deps.setUnseen?.(unseen).catch(() => false);
    }
    this.showPhase();
    const ended = this.deps.end?.('finished') ?? Promise.resolve(false);
    void ended.then((ok) => {
      // A host without the automatic end: the vendor finishes with "Bitir".
      if (!ok && this.phaseValue === 'finishing') { this.lastSent = ''; this.send(this.deps.t('objectCapture.guided.prompts.complete')); }
    }, () => undefined);
  }

  // MARK: - The AI

  private logAi(kind: 'recognise' | 'guide', started: number, reply: CaptureAiReply<RecogniseAnswer | GuideAnswer> | null, error?: unknown): void {
    const ms = Math.max(0, Math.round(this.deps.now() - started));
    if (reply) {
      // §21.6: the answer's template, parts, confidence, face(s) and the first 120 characters of its reason (model text).
      const fields: Record<string, DiagnosticsValue> = { event: 'ai', kind, ok: true, ms, usd: reply.usd };
      const answer = reply.answer;
      if ('template' in answer) {
        fields.template = answer.template as AiTemplate;
        if (answer.parts.length > 0) fields.parts = answer.parts.join(',');
        fields.confidence = round(answer.confidence, 3);
        // §23 P1.7 (P1 follow-up 3): every face, the bottom included, is logged as its frame label.
        fields.faces = answer.faces.map((f) => manifestFace({ face: f.face, confidence: null }).face).join(',');
        fields.faceConfidences = answer.faces.map((f) => String(round(f.faceConfidence, 3))).join(',');
      } else {
        if (answer.partsSeen.length > 0) fields.parts = answer.partsSeen.join(',');
        fields.face = manifestFace({ face: answer.face, confidence: null }).face;
        fields.faceYaw = round(answer.faceYawDeg, 1);
        fields.faceConfidence = round(answer.faceConfidence, 3);
      }
      const reason = aiReasonForLog(answer.reason);
      if (reason) fields.aiReason = reason;
      this.deps.log?.(fields);
    } else this.deps.log?.({ event: 'ai', kind, ok: false, ms, code: aiErrorCode(error), ...failureFacts(error) });
  }

  private startRecognise(): void {
    // CLO (c): only views with a product mask (the host crops them to the product); the server takes one or two.
    const views = this.stills.filter((s) => s.role === 'view' && stillCounts(s) && s.hasMask).slice(0, 2);
    const { aiImage, recognise } = this.deps;
    if (!aiImage || !recognise || this.aiOff) {
      this.aiUnreachable = true;
      this.phaseValue = 'choosing';
      this.showPhase();
      return;
    }
    if (views.length === 0) {
      // No crop of the product to send: no call, the vendor picks the template from the chips.
      this.deps.log?.({ event: 'ai', kind: 'recognise', ok: false, ms: 0, code: 'NO_MASK' });
      this.phaseValue = 'choosing';
      this.showPhase();
      return;
    }
    this.phaseValue = 'recognising';
    this.showPhase();
    const started = this.deps.now();
    void this.track(Promise.all(views.map((s) => aiImage(s.index)))
      .then((images) => recognise(images, { ...this.deps.hints }, this.confirmedSize)))
      .then((reply) => {
        this.logAi('recognise', started, reply);
        // §21.2: the opening's stills get their faces from the name call (the guidance call is never made for them), one per
        // image in the order sent; also when the answer comes too late for the phase.
        reply.answer.faces.forEach((face, i) => {
          const still = views[i];
          if (!still) return;
          still.aiFace = { face: face.face, confidence: face.faceConfidence };
          this.writeLabel(still);
        });
        this.deps.onProgress?.(this.coverage);
        if (this.phaseValue !== 'recognising') return;
        this.answer = reply.answer;
        // OC-14 template optional (owner answer a): no template found: the capture goes on without asking.
        if (reply.answer.template === 'none') { this.confirmNoTemplate(reply.answer.parts); return; }
        this.phaseValue = 'proposal';
        this.showPhase();
      }, (error: unknown) => {
        this.logAi('recognise', started, null, error);
        if (aiTurnedOff(error)) this.aiOff = true;
        if (this.phaseValue !== 'recognising') return;
        this.aiUnreachable = true;
        this.phaseValue = 'choosing';
        this.showPhase();
      });
  }

  private startGuide(still: Still, request: CoverageRequest): void {
    const { aiImage, guideAi } = this.deps;
    const started = this.deps.now();
    const pending = { still, until: started + GUIDE_WAIT_MS };
    this.pendingGuide = pending;
    still.labelUntil = started + GUIDE_WAIT_MS + LATE_LABEL_WAIT_MS;
    // The rules' next request stands until the AI answers in time; the end waits for the answer (advance).
    // §22.5 W2.3 (wave 2 review, I2): "Yapay zekâ bakıyor…" comes with the next signals after "Kaydedildi", never over it.
    this.advance(still);
    const snapshot = this.guideSnapshot(still);
    void this.track(aiImage!(still.index)
      .then((image) => guideAi!(image, snapshot, this.parts, this.answer?.product ?? null)))
      .then((reply) => {
        this.logAi('guide', started, reply);
        this.guideFailures = 0;
        // Its time ran out already (the rules decided then) or a later still's call is out: the answer is dropped.
        // §21.2: its face labels the still whenever it comes (a late answer still names what the still shows).
        const before = this.coverageKey();
        delete still.labelUntil;
        still.aiFace = { face: reply.answer.face, confidence: reply.answer.faceConfidence };
        this.writeLabel(still);
        this.checkTap(still, true);
        // Flow v3 review (finding 9): a late face may change what is seen: the progress and the rules hear of it.
        if (this.pendingGuide !== pending) { this.lateLabel(before, !still.evaluated); return; }
        this.pendingGuide = null;
        if (this.phaseValue !== 'shooting') { this.lateLabel(before); return; }
        if (this.deps.now() > pending.until) { this.advance(still); return; }
        still.ai = { blurred: reply.answer.blurred, partsSeen: reply.answer.partsSeen };
        if (reply.answer.blurred) this.blurredUntil = this.deps.now() + BLURRED_LINE_MS;
        // §22.5 W2.4: the sides the other stills show, before this still's answer counts.
        const others = this.coverageOf(this.stills.filter((s) => s !== still)).sidesSeen;
        this.advance(still, reply.answer.blurred ? request : this.aiNext(reply.answer, still));
        // §22.5 W2.3: an answer in time (not blurred: that line stands) says what it saw and what comes next, with the next
        // signals (aiText decides whether it may show). Wave 2 review (M2): only about the latest still; after a manual
        // press while the call was out, the line would describe an older still.
        if (!reply.answer.blurred && this.phaseValue === 'shooting' && still === this.stills.at(-1)) {
          this.aiLine = { text: this.answerLine(reply.answer, others, still.request ?? null), until: this.deps.now() + AI_SEEN_LINE_MS };
        }
      }, (error: unknown) => {
        this.logAi('guide', started, null, error);
        // Review M3: no label is coming: the still's miss may be counted.
        const unlabelled = still.labelUntil !== undefined && !still.evaluated;
        delete still.labelUntil;
        // The host refusing a still without a mask (NO_MASK) is no failure of the AI.
        if (aiErrorCode(error) !== 'NO_MASK') this.guideFailures += 1;
        if (aiTurnedOff(error) || this.guideFailures >= MAX_GUIDE_FAILURES) this.aiOff = true;
        if (this.pendingGuide !== pending) { if (unlabelled && this.phaseValue === 'shooting' && this.pendingGuide === null) this.advance(); return; }
        this.pendingGuide = null;
        // No answer: the rules decide now (and may end the capture).
        if (this.phaseValue === 'shooting') this.advance(still);
      });
  }

  /**
   * §22.5 W2.3/W2.4: the line the AI's state shows instead of the guidance, or null: "Yapay zekâ bakıyor…" while a call is
   * out, then the answer's line for AI_SEEN_LINE_MS. Wave 2 review (I2): only in turn and "İkisi" modes with the turn
   * tracked (`aiLinesOn`), never while a still is taken or just stored, and never over a line in AI_LINE_BLOCKED; the
   * answer's line also gives way once the shutter holds for the next still ("kıpırdama"). Neither holds the shutter.
   */
  private aiText(now: number, shown: string, waiting: boolean): string | null {
    if (!this.aiLinesOn() || this.state.phase === 'capturing' || this.state.phase === 'stored' || AI_LINE_BLOCKED.has(shown)) return null;
    if (waiting) return this.deps.t('objectCapture.guided.ai.looking');
    if (this.aiLine && now < this.aiLine.until && this.state.phase !== 'holding') return this.aiLine.text;
    this.aiLine = null;
    return null;
  }

  /** §22.5 (wave 2 review, I2): the AI's lines show in turn and "İkisi" modes with the turn tracked, as `turnLine`'s words. */
  private aiLinesOn(): boolean {
    return this.turnModeValue !== 'walk' && !!this.signals?.turnMode;
  }

  /**
   * §22.5 W2.3: "Gördüğüm: sol yan (%85) · Sırada: sağ yan" from the computed face (sure enough to be the still's label,
   * else "emin değilim") and the request the answer led to; never the model's reason. W2.4: a horizontal face the other
   * stills already show says so, then the turn to the next missing horizontal side (`repeatLine`); not when the still was
   * asked for that side (one more view for the size, a retake): then the vendor did as asked.
   */
  private answerLine(answer: GuideAnswer, others: readonly ProductCaptureSide[], asked: CoverageRequest | null): string {
    const { t } = this.deps;
    const sure = answer.face !== 'unknown' && answer.faceConfidence >= AI_FACE_MIN_CONFIDENCE;
    const askedFor = asked !== null && 'side' in asked && asked.side === answer.face;
    const repeat = sure && !askedFor && isHorizontal(answer.face) && others.includes(answer.face) ? this.repeatLine(answer.face) : null;
    if (repeat !== null) return repeat;
    const request = this.request;
    const next = 'side' in request ? t(`objectCapture.guided.ai.next.${request.side}`)
      : 'part' in request ? t('objectCapture.guided.ai.next.part', { part: t(`objectCapture.guided.roles.${request.part}`) })
        : t('objectCapture.guided.ai.next.three_quarter');
    // §23 P1.6: the face only, never its confidence as a number.
    return sure ? t('objectCapture.guided.ai.seen', { face: t(`objectCapture.guided.ai.faces.${answer.face}`), next })
      : t('objectCapture.guided.ai.unsure', { next });
  }

  /**
   * §22.5 W2.4: "Sol yan zaten var; ürünü çevir: önü senin soluna baksın" (W2.2's words, `turnAction`), and for "İkisi"
   * "…; etrafından dolaş ya da ürünü çevir: …". Wave 2 review (I3): only for a horizontal face, only while the request is
   * a missing horizontal side, only in turn and "İkisi" modes with the turn tracked; else null (the "Gördüğüm" line).
   * No walk direction is ever named here: "İkisi" says "etrafından dolaş" without one, so it cannot disagree with the
   * live pose the guidance (`guide`) goes by.
   */
  private repeatLine(face: HorizontalSide): string | null {
    const { t } = this.deps;
    const side = 'side' in this.request ? this.request.side : null;
    if (!this.aiLinesOn() || !isHorizontal(side) || !this.coverage.missingSides.includes(side)) return null;
    const already = t(`objectCapture.guided.ai.already.${face}`);
    const action = t(`objectCapture.guided.turn.lower.${turnAction(side, 'right')}`);
    return t(this.turnWordsOnly() ? 'objectCapture.guided.ai.repeat' : 'objectCapture.guided.ai.repeatBoth', { already, action });
  }

  /** The guidance answer's time ran out: it no longer holds the shutter or the end, and the rules decide. */
  private expireGuide(): void {
    const pending = this.pendingGuide;
    const now = this.deps.now();
    // Review M3: a label that never landed within its late wait: the still's miss is counted now.
    const lapsed = this.stills.filter((s) => !s.evaluated && s.labelUntil !== undefined && now >= s.labelUntil);
    for (const still of lapsed) delete still.labelUntil;
    if (!pending || now <= pending.until) {
      if (lapsed.length > 0 && !pending && this.phaseValue === 'shooting') this.advance();
      return;
    }
    this.pendingGuide = null;
    if (this.phaseValue === 'shooting') this.advance(pending.still);
  }

  /**
   * §23 P1.5: the coverage sent with a still's guidance call: the sides seen so far with this still's own (its phone label,
   * and what the geometry credits it with), so the AI is never asked about the side it is looking at as missing.
   */
  private guideSnapshot(still: Still): { sidesSeen: ProductCaptureSide[]; partsSeen: string[] } {
    const cov = this.coverage;
    const own = new Set<ProductCaptureSide>([...cov.sidesSeen, ...sidesOfStill(still, this.start.bottomVisible, this.aiLeftRight())]);
    const phone = phoneFace(still);
    if (phone) own.add(phone);
    const order: readonly ProductCaptureSide[] = ['front', 'right', 'back', 'left', 'top', 'bottom'];
    return { sidesSeen: order.filter((side) => own.has(side)), partsSeen: [...cov.partsSeen] };
  }

  /**
   * §23 P1.5: the AI's `next` is advice, not the queue (the queue is the phone's coverage): it is taken only when it names
   * a required side or part still missing that was not dropped, and never a side this still was just labelled with (the
   * AI's face or the phone's); else null (the rules').
   */
  private aiNext(answer: GuideAnswer, still: Still): CoverageRequest | null {
    const cov = this.coverage;
    const next = answer.next;
    if (!next) return null;
    const request: CoverageRequest = 'side' in next ? { side: next.side } : { part: next.part };
    if (this.dropped.some((d) => sameRequest(d, request))) return null;
    if ('side' in next) {
      // OC-14 Finding A: in walk mode the AI's own left/right says nothing about the still.
      const aiFace = this.aiLeftRight() === 'ignored' && (answer.face === 'left' || answer.face === 'right') ? null : answer.face;
      const labelled = next.side === aiFace || next.side === phoneFace(still)
        || sidesOfStill(still, this.start.bottomVisible, this.aiLeftRight()).includes(next.side);
      return cov.missingSides.includes(next.side) && !labelled ? request : null;
    }
    return cov.missingParts.includes(next.part) ? request : null;
  }
}
