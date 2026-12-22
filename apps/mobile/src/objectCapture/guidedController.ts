import {
  aiReasonForLog, aiTurnedOff, captureAiErrorCode, type AiFace, type AiImage, type AiTemplate, type CaptureAiReply, type GuideAnswer, type RecogniseAnswer,
} from './captureAi';
import { missingPhotoSlots } from '@keyif/scene-schema';
import {
  phoneFace, poseFromPosition, poseFromTransform, stillCounts, stillLabel, topOf, type AiLeftRight, type CoveragePose, type CoverageStill, type StillLabel,
} from './coverage';
import {
  PRODUCT_CAPTURE_TEMPLATES, type ProductCaptureFace, type ProductCaptureFrameLabel, type ProductCaptureSide, type ProductCaptureSize,
  type ProductCaptureTemplateId,
} from './depthCapture';
import {
  gatesOf, isFramed, isNear, lookDifference, LOOK_NEW, LOOK_STILL, MIN_MASK_MARGIN, NO_PROBLEM, parseSignals, problemOf, settleProblem, setupOf, sharpnessFloor, SHARPNESS_WINDOW_MS,
  shutter, SHUTTER_START, type CaptureSignals, type HoldKey, type ProblemKey, type ProblemState, type SetupKey, type ShutterState, type SignalBox, type SignalTurn, type TurnMode,
} from './guidance';
import type { DialSide, DialState, DiagnosticsValue, GuidedAction, GuidedActionDetail, GuidedChoice, GuidedStill, StillTurn } from './guidedCapture';
import { PHOTO_UPLOAD_MIN } from './photoSlots';
import { templateRoles } from './shotPlan';
import {
  checklistViews, DIAL_VIEWS, faceOfView, ROUND_VIEWS, roundViewAt, suggestedView, targetOfView, viewOfPose, viewOfStill, type ViewEvidence, type ViewSlot,
} from './views';
import { failureFacts } from './xhrPost';

/** OC-12 P2.5: a recorder event's fields (recording.ts). */
export type RecordFields = Record<string, unknown>;

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md): the JS side of a live guided capture. The screen follows the vendor:
 * 1. The AR measure lines are the host's own; while they are up (`measure: "measuring"`) no still is taken.
 * 2. Then a photo is taken by itself whenever the product is in the frame, sharp and steady and the view differs enough
 *    from the photos there are. "Deklanşör" takes one at any time. There is no order, no target and no waiting for a step.
 * 3. The progress text is the checklist: the last photo's view, every view ticked or not, one quiet suggestion.
 * 4. The line above it is empty unless something is wrong (guidance.ts `problemOf`) or the vendor is asked something:
 *    which side a photo shows when neither the phone nor the AI can say, or (the test build) what the product is. No
 *    question holds the shutter.
 * 5. The capture ends when the vendor taps "Bitir", never by itself.
 *
 * Kept from OC-12: the box locked at "Doğru" that turns with the product (§21.3), each still's face label in its manifest
 * frame (§21.2), the AI's name call and its judgement of single stills (§20.3; the vendor build makes no AI call), and CLO
 * (c): only stills with a product mask go to the AI.
 * Its effects are injected, so it is tested without the native host or the network.
 */
export type GuidedControllerDeps = {
  /** Translated text (i18next's `t`). */
  t(key: string, options?: Record<string, unknown>): string;
  /** `spoken`: the progress text for a screen reader (ticks said in words). */
  setLine(line: string, progress: string, notShotEnabled: boolean, choices: GuidedChoice[], dial?: DialState, spoken?: string): void;
  capture(request: { target: string; role: 'view' | 'closeup'; part: string | null; auto: boolean }): Promise<unknown>;
  now(): number;
  /** The vendor's hints (sent with the name call). */
  hints: Readonly<Record<string, string>>;
  /**
   * OC-12 §19 / §20, the test build's diagnostics: one line per change of the prompt key or the shutter phase
   * (`{event: 'prompt', prompt, shutter}`), per failed still (`{event: 'stillFailed', code}`), per label and per AI call.
   * Keys, ids, numbers and closed words only: never a line, a hint, an image or an answer's text.
   */
  log?(fields: Record<string, DiagnosticsValue>): void;
  /**
   * OC-12 P2.5, the test stack's recorder (recording.ts; absent when the capture is not recorded): the prompt keys, the
   * shutter's decisions (`auto`, `press`, `novelty_block`, `failed`), each stored still's result and view, the actions and
   * choices. Fire and forget: it never throws into the controller and is never awaited.
   */
  record?(event: string, fields: RecordFields): void;
  /** §20: the native header's template. */
  setTemplate?(templateId: ProductCaptureTemplateId): Promise<boolean>;
  /** OC-14 template optional: the capture goes on without a template (the header's `templateNone`). */
  setNoTemplate?(): Promise<boolean>;
  /** §20.3: a stored still's crop for the AI, and the two calls. Absent: no AI (the vendor build). */
  aiImage?(index: number): Promise<AiImage>;
  recognise?(images: AiImage[], hints: Record<string, string>, confirmedSize: ProductCaptureSize | null): Promise<CaptureAiReply<RecogniseAnswer>>;
  guideAi?(image: AiImage, coverage: { sidesSeen: ProductCaptureSide[]; partsSeen: string[] }, parts: string[], product: string | null): Promise<CaptureAiReply<GuideAnswer>>;
  /** Keeps the views decided so far and the AI calls made, after every photo and answer: the app may be closed at any time. */
  keep?(views: ReadonlyMap<number, ViewSlot | null>, aiCalls: number): void;
  /** §21: whether the host tracks the product's turn, and a stored still's label into its manifest frame. */
  setTurnMode?(mode: TurnMode): Promise<boolean>;
  setFrameLabel?(index: number, face: ProductCaptureFace, confidence: number | null): Promise<boolean>;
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
  /** OC-40: the view an earlier session decided (null: it could not tell); absent when none was kept. */
  view?: ViewSlot | null;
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
  /** Flow v3 review (finding 7): the mode a resumed draft kept. */
  captureMode?: TurnMode;
  /** OC-14 §4: the side a finished capture's card asks for: suggested first, never required. */
  appendSide?: ProductCaptureSide;
  /** The AI calls this capture made in earlier sessions. */
  aiCalls?: number;
};

/** What the vendor is asked about the product (the test build): nothing holds the shutter meanwhile. */
export type ControllerPhase = 'shooting' | 'recognising' | 'proposal' | 'choosing';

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
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** OC-12 §19: a failed still's line (with its code) stays this long; the shutter rests meanwhile (ms). */
export const STILL_FAILED_LINE_MS = 4000;
/** After this many failed stills in a row only "Deklanşör" takes the next one. */
export const MAX_AUTO_FAILURES = 3;
/** A blurred still's line stays this long (ms). */
export const BLURRED_LINE_MS = 3000;
/** How long the screen waits for the AI's labels after the end (ms). */
export const GUIDE_WAIT_MS = 4000;
/** After this many guidance calls in a row without an answer, the capture stops calling (offline). */
export const MAX_GUIDE_FAILURES = 2;
/** At most this many guidance calls a capture (before OC-40: one for every still after the second, up to 22). */
export const MAX_GUIDE_CALLS = 10;
/** The question which side a photo shows stays this long (ms); the photo is then labelled in the grid. */
export const VIEW_QUESTION_MS = 15_000;
/** A tap this soon after the question changed was meant for the one before it (ms). */
export const VIEW_ANSWER_MIN_MS = 500;

/** A photo is taken by itself only this many degrees from every other one, or this many times nearer or farther. */
export const NOVELTY_ANGLE_DEG = 15;
export const NOVELTY_DISTANCE_RATIO = 1.35;
/** By itself, at most this many photos of one view and in all. "Deklanşör" takes more (the host keeps up to 40). */
export const MAX_AUTO_PER_VIEW = 2;
export const MAX_AUTO_STILLS = 24;
/** Blurred ones do not count above, so by itself at most this many are stored at all: the host's 40 keep room for a press. */
export const MAX_AUTO_STORED = 34;
/** The host stores no more than this (ProductDepthLimits.maxFrames). */
export const MAX_STILLS = 40;
/** By itself, at most this many tries of one view that come out blurred. */
export const MAX_BLURRED_TRIES = 3;
/** With the product's turn not known: the time between two photos taken by themselves (ms). *Assumption* (D6). */
export const UNKNOWN_TURN_GAP_MS = 2500;
/**
 * A product in the vendor's hands is left alone until it stood still this long (ms): what the camera sees now is compared with
 * everything it saw in that time, so a slow turn is one too. *Assumption* (D6).
 */
export const PRODUCT_SETTLE_MS = 1000;
/** ...but a restless picture never holds the shutter longer than this (ms); a turn the host follows does, and the line says so. */
export const PRODUCT_SETTLE_MAX_MS = 6000;
const PRODUCT_TURN_DEG = 5;
/** A measured yaw also jitters at rest: it is a turn only when it kept going one way for this long (ms), or the look changes too. */
const TURN_WAY_MS = 2000;
const TURN_WAY_SHARE = 0.7;
/** Two looks are compared only from about the same place: a phone that moves sees another picture of a product at rest. */
const SAME_PLACE_DEG = 5;
const SAME_PLACE_RATIO = 1.1;
/** A handled product that looks as in a photo there is, for this long (ms): no photo will come by itself. */
const ALIKE_LINE_MS = 3000;
/** The same without a movement seen (a very dark product looks the same all round, hands or not), while the turn is unknown (ms). */
const ALIKE_UNKNOWN_MS = 8000;
/** An answer names the product's front when the photo's place is within this of the side it names (the box has four sides). */
const ANCHOR_TOLERANCE_DEG = 30;
/** Without a look (an older host): the mask's share of the frame changed by this much. */
const COVERAGE_CHANGE = 0.15;

/**
 * `hasMask`: the host stored a product mask with the still (its AI crop can be made; CLO row (c)). `written`: the label last
 * sent to its manifest frame. `floor`: the sharpness it needed.
 */
type Still = CoverageStill & ViewEvidence & {
  transform: number[] | null; hasMask: boolean; written?: string; floor: number;
  /** How the product looked, and the camera and the mask's share then: what tells a new view when the turn is not known. */
  look: number[] | null; at: CoveragePose | null; share: number | null;
  /** The lock its pose is against (0: none), and whether the product's turn since that lock was measured. */
  lock: number; turnKnown: boolean;
  /** Flow v3 review (finding 3): a resumed still of an earlier turn epoch: never posed against this session's lock. */
  earlierEpoch?: boolean;
  /**
   * OC-14 Finding B: a still of the resumed draft (not of this run) and the phone label its manifest frame holds (none when
   * the label is the AI's or unknown), kept when a walk-mode resume's lock has the viewer's front.
   */
  resumed?: boolean;
  keptFace?: Exclude<AiFace, 'unknown'> | null;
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
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const deg = (radians: number) => (radians * 180) / Math.PI;

/** The angle (degrees) between two poses' directions from the box centre. */
function poseAngle(a: { azimuth: number; elevation: number }, b: { azimuth: number; elevation: number }): number {
  const r = Math.PI / 180;
  const dir = (p: { azimuth: number; elevation: number }) => [Math.sin(p.azimuth * r) * Math.cos(p.elevation * r), Math.sin(p.elevation * r),
    Math.cos(p.azimuth * r) * Math.cos(p.elevation * r)];
  const [u, v] = [dir(a), dir(b)];
  const dot = u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}

const farther = (a: number, b: number) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b));
/** The same box with its front `quarters` quarter turns on: the width and the depth swap with an odd one. */
function frontTurned(box: SignalBox, quarters: number): SignalBox {
  const { width, depth, height } = box.size;
  return { ...box, yaw: wrapAngle(box.yaw + (quarters * Math.PI) / 2), size: quarters % 2 === 0 ? box.size : { width: depth, depth: width, height } };
}
/** The answer carries its photo, so that it never labels the one taken while the vendor was tapping. */
const choiceOfView = (index: number, view: ViewSlot) => `view:${index}:${view.toLowerCase()}`;
/** The view the card's one request names (a side of the product). */
const VIEW_OF_SIDE: Readonly<Record<ProductCaptureSide, ViewSlot>> = { front: 'FRONT', back: 'BACK', left: 'SIDE_LEFT', right: 'SIDE_RIGHT', top: 'TOP', bottom: 'BOTTOM' };

export class GuidedController {
  private state: ShutterState = SHUTTER_START;
  private failure: { code: string; until: number } | null = null;
  private failures = 0;
  private lastLogged = '';
  /** P2.5: the last prompt key and the last line recorded; whether only the view's being old holds the auto-shutter. */
  private recordKey = '';
  private lastRecorded = '';
  private noveltyHeld = false;
  private lastSent = '';
  private phaseValue: ControllerPhase = 'shooting';
  /** The name call was made (once a capture). */
  private named = false;
  private templateId: ProductCaptureTemplateId;
  private templateConfirmed: boolean;
  /**
   * OC-14 template optional: the capture goes on without a template (the AI's `none` or the "Başka bir ürün" chip).
   * `templateConfirmed` keeps its meaning (a real template).
   */
  private templateNone: boolean;
  private aiParts: string[] | null = null;
  private answer: RecogniseAnswer | null = null;
  private aiUnreachable = false;
  private aiOff = false;
  private guideFailures = 0;
  private guideCalls: number;
  private nameCalls = 0;
  private guiding = false;
  private guideQueue: Still[] = [];
  /** The host's ARKit session number last seen in the signals (null before one, or from an older host). */
  private segment: number | null = null;
  private turnGeneration: number | null = null;
  private blurredUntil = 0;
  private readonly stills: Still[];
  private box: CaptureSignals['box'] = null;
  /**
   * Device test 2: the box frozen at "Doğru" (or, with a size confirmed earlier, the first box after a resume, a retry or
   * a new tap): poses use it, never the live box after it.
   */
  private lockedBox: SignalBox | null = null;
  /**
   * OC-40: the lock's number, and whether its front is the product's. The host turns a new lock's front to the camera; that is
   * the product's front only the first time, when the vendor was asked to stand there. Later (another tap, "Tekrar dene", a
   * resume without the draft's front) nobody knows until one answer about a photo says it (`anchor`).
   */
  private lock = 0;
  private lockedAt = Number.POSITIVE_INFINITY;
  private frontKnown = true;
  /** A turn was measured under this lock: the host counts it from the first photo it can measure. */
  private referenced = false;
  /** The lock was carried over the start of a new mode: the host's restart does not end it. */
  private carried = false;
  private signals: CaptureSignals | null = null;
  /** §21.3: the host's tracked turn on the last signals (null while not tracked). */
  private liveTurn: SignalTurn | null = null;
  private confirmedSize: ProductCaptureSize | null = null;
  private sizeConfirmed: boolean;
  private turnModeValue: TurnMode = 'both';
  /** Flow v3 review (finding 5): the host's last accepted turn (a refused alignment poses its still against it). */
  private lastAccepted: { yaw: number; shiftX: number; shiftZ: number } | null = null;
  /** Flow v3 review (finding 9): every label this run decided (the request carries the ones the host could no longer take). */
  private readonly decided = new Map<number, FrameLabel>();
  /** The AI calls in flight, so the screen can wait for their labels before the request (`settled`). */
  private readonly inFlight = new Set<Promise<unknown>>();
  private problem: ProblemState = NO_PROBLEM;
  /** What the camera showed lately (its sharpness), where it was, and when the product last moved. */
  private sharpness: { at: number; value: number }[] = [];
  private lastCamera: { at: number; position: [number, number, number] } | null = null;
  private seen: { at: number; yaw: number | null; look: number[] | null; share: number | null; place: CoveragePose | null }[] = [];
  private productMoves: 'turned' | 'restless' | null = null;
  private productMovedAt = Number.NEGATIVE_INFINITY;
  /** Why no photo comes by itself although nothing is wrong. */
  private hold: HoldKey | null = null;
  private held: ProblemState<HoldKey> = NO_PROBLEM;
  private readySince: number | null = null;
  private alikeSince: number | null = null;
  private storedAt = Number.NEGATIVE_INFINITY;
  /** The photo whose side the vendor is asked. */
  private question: { still: Still; since: number; until: number } | null = null;

  constructor(private readonly start: GuidedStart, private readonly deps: GuidedControllerDeps) {
    this.templateId = start.templateId;
    this.templateConfirmed = start.templateConfirmed;
    this.templateNone = !start.templateConfirmed && start.templateNone === true;
    this.sizeConfirmed = start.sizeConfirmed === true;
    this.guideCalls = start.aiCalls ?? 0;
    const floor = sharpnessFloor((start.stills ?? []).map((s) => s.sharpness));
    // §21.2: a resumed still keeps its label: an AI one as the AI's face; a phone one is made again from its pose, except
    // (flow v3 review, finding 3) for a still of an earlier turn epoch, whose stored label stands and which is never posed.
    this.stills = (start.stills ?? []).map((s) => {
      const earlierEpoch = typeof s.turnEpoch === 'number' || typeof s.productYaw === 'number';
      const ai = s.face && typeof s.faceConfidence === 'number' ? { face: s.face, confidence: s.faceConfidence } : null;
      const keptFace = !ai && s.face && s.face !== 'unknown' ? s.face : null;
      return { index: s.index, role: s.role, sharpness: s.sharpness, floor, pose: null, look: null, at: null, share: null, lock: 0, turnKnown: false,
        transform: earlierEpoch ? null : s.transform, hasMask: s.mask, earlierEpoch, aiFace: ai, resumed: true, keptFace,
        storedFace: earlierEpoch ? keptFace : null, ...(s.view !== undefined ? { keptView: s.view } : {}),
        ...(earlierEpoch ? { azimuthKnown: false } : {}),
        written: s.face ? labelKey({ face: s.face, confidence: s.faceConfidence ?? null }) : undefined };
    });
    // Flow v3 review (finding 7): the draft's own mode stands.
    if (start.captureMode) this.turnModeValue = start.captureMode;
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
  /** The AI's parts, else a confirmed template's; none without a template (never the placeholder's). */
  get parts(): string[] { return this.aiParts ?? (this.templateConfirmed ? templateRoles(this.templateId) : []); }
  /** §21.3: how the host takes the product (walk: it stays put). */
  get turnMode(): TurnMode { return this.turnModeValue; }
  /** §21.2: each still's label (index order). */
  get labels(): { index: number; label: StillLabel }[] { return this.stills.map((s) => ({ index: s.index, label: stillLabel(s, this.aiLeftRight()) })); }

  /**
   * OC-14 Finding A: a product that stays put has its azimuth always known, so the AI's left/right (chance level on the
   * recorded side views) never labels its manifest frame. The vendor's views (views.ts) never trust it at all.
   */
  private aiLeftRight(): AiLeftRight {
    return this.turnModeValue === 'walk' ? 'ignored' : 'trusted';
  }

  /** OC-12 §12 P2.3: the host's last wall-behind reading (null: unknown, also from a host without it). */
  get wallBehind(): boolean | null { return this.signals?.wallBehind ?? null; }
  /** OC-12 §12 P2.3: the parts the AI named for the product (null when it named none). */
  get aiPartsNamed(): readonly string[] | null { return this.aiParts; }
  /**
   * Flow v3 review (finding 9): the labels this run decided, by frame (the last of each). A label decided after the host
   * ended (an AI answer past its 4 s, or after "Bitir") never reached the manifest; the screen sends these with the request.
   */
  get frameLabels(): FrameLabel[] { return [...this.decided.values()].sort((a, b) => a.index - b.index); }

  /** Flow v3 review (finding 9): resolves when no AI call is in flight, or after `timeoutMs` (ms), whichever is first. */
  async settled(timeoutMs: number): Promise<void> {
    // The capture is over: the photos still waiting for a call go to the grid as they are.
    this.guideQueue = [];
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

  // MARK: - The views

  private counts(still: Still): boolean { return stillCounts(still, still.floor); }
  /** OC-40: each still's view (null: nobody knows yet), by its index; the screen keeps them for the grid and a resume. */
  get views(): Map<number, ViewSlot | null> { return new Map(this.stills.map((s) => [s.index, viewOfStill(s)])); }
  /** The views the photos that count show. */
  get taken(): ReadonlySet<ViewSlot> {
    return new Set(this.stills.flatMap((s) => { const view = this.counts(s) ? viewOfStill(s) : null; return view ? [view] : []; }));
  }
  private get fixed(): boolean { return this.turnModeValue === 'walk'; }
  get checklist(): ViewSlot[] { return checklistViews({ fixed: this.fixed, againstWall: this.start.againstWall }); }

  /**
   * The text under the line: the last photo's view, the checklist (taken views ticked), then one suggestion, or that the
   * photos are enough. Nothing in it is an order. `spoken`: for a screen reader, the ticks in words.
   */
  private progressText(spoken = false): string {
    const { t } = this.deps;
    if (this.stills.length === 0 && (!this.signals || setupOf(this.signals) !== null)) return '';
    const name = (view: ViewSlot) => t(`captureAdvice.slot.${view}`);
    const taken = this.taken;
    const list = this.checklist;
    const last = this.stills.at(-1);
    const lines: string[] = [];
    if (last && this.counts(last)) {
      const view = viewOfStill(last);
      lines.push(view ? t('objectCapture.guided.views.last', { view: name(view) }) : t('objectCapture.guided.views.lastUnknown'));
    }
    // A name never breaks across lines, nor leaves its tick.
    const names = (wanted: boolean) => list.filter((view) => taken.has(view) === wanted).map(name).join(', ') || t('objectCapture.guided.dial.none');
    lines.push(spoken ? t('objectCapture.guided.views.spoken', { taken: names(true), missing: names(false) }) : list.map((view) => `${taken.has(view) ? '✓' : '○'} ${name(view)}`.replace(/ /g, '\u00a0')).join('   '));
    if (this.stills.length >= PHOTO_UPLOAD_MIN && missingPhotoSlots([...taken]).length === 0) lines.push(t('objectCapture.guided.views.enough'));
    const next = suggestedView(list, taken, this.start.appendSide ? VIEW_OF_SIDE[this.start.appendSide] : null);
    if (next) lines.push(t('objectCapture.guided.views.suggest', { view: name(next) }));
    return lines.join('\n');
  }

  /** §21.3: the dial from the checklist: a side taken is filled, one still missing outlined, one not in the list off. */
  dial(): DialState {
    const { t } = this.deps;
    const taken = this.taken, list = this.checklist;
    const state = (side: DialSide) => (taken.has(DIAL_VIEWS[side]) ? 'seen' : list.includes(DIAL_VIEWS[side]) ? 'missing' : 'off') as DialState[DialSide];
    const states = Object.fromEntries(DIAL_SIDES.map((side) => [side, state(side)])) as Record<DialSide, DialState[DialSide]>;
    const names = (wanted: DialState[DialSide]) => DIAL_SIDES.filter((side) => states[side] === wanted).map((side) => t(`objectCapture.guided.dial.sides.${side}`)).join(', ');
    const label = t('objectCapture.guided.dial.label', { seen: names('seen') || t('objectCapture.guided.dial.none'), missing: names('missing') || t('objectCapture.guided.dial.none') });
    return { ...states, label };
  }

  // MARK: - The line

  /** The vendor's questions, with their buttons: the last photo's side, else (the test build) what the product is. */
  private asked(now: number): { key: string; line: string; choices: GuidedChoice[] } | null {
    const { t } = this.deps;
    const choice = (id: string, label: string): GuidedChoice => ({ id, label });
    if (this.question && now >= this.question.until) this.question = null;
    if (this.question) {
      const { still } = this.question;
      return { key: 'hold', line: t('objectCapture.guided.views.question'),
        choices: this.answersFor(still).map((view) => choice(choiceOfView(still.index, view), t(`captureAdvice.slot.${view}`))) };
    }
    switch (this.phaseValue) {
      case 'proposal': {
        const answer = this.answer!;
        const parts = answer.parts.map((role) => t(`objectCapture.guided.roles.${role}`)).join(', ');
        return { key: 'proposal', line: t('objectCapture.guided.recognised', { product: answer.product, parts }),
          choices: [choice('confirm', t('objectCapture.guided.choices.confirm')), choice('change', t('objectCapture.guided.choices.change'))] };
      }
      case 'choosing':
        return { key: 'choose_template', line: t(this.aiUnreachable ? 'objectCapture.guided.aiUnreachable' : 'objectCapture.guided.chooseTemplate'),
          choices: [...PRODUCT_CAPTURE_TEMPLATES.map((id) => choice(`template:${id}`, t(`objectCapture.guided.templates.${id}`))),
            choice('template:none', t('objectCapture.guided.otherProduct'))] };
      default: return null;
    }
  }

  /** What a photo may show: from above with its side known, that side or the top; else every view of the list but a close detail. */
  private answersFor(still: Still): ViewSlot[] {
    if (still.pose && still.framed !== false && still.azimuthKnown !== false && topOf(still.pose) === 'partly') return ['TOP', roundViewAt(still.pose.azimuth)];
    return [...ROUND_VIEWS, 'TOP' as const, 'BOTTOM' as const].filter((view) => this.checklist.includes(view));
  }

  /** The one choice about the product itself: it cannot be turned (or, taken back, it can). Only on a host that tracks the turn. */
  private modeChoices(): GuidedChoice[] {
    if (!this.sizeConfirmed || !this.signals?.turnMode) return [];
    return [this.fixed ? { id: 'mode:both', label: this.deps.t('objectCapture.guided.turn.turnable') } : { id: 'mode:walk', label: this.deps.t('objectCapture.guided.turn.fixed') }];
  }

  /**
   * What the screen says now: a failed still (with its code), a real problem, a setup step of the host, the last still
   * blurred, a question; else nothing.
   */
  private speak(now: number): void {
    // The still is being written: what the screen says stands.
    if (this.state.phase === 'capturing') { this.logPrompt('capturing'); return; }
    const { t } = this.deps;
    const say = (key: ProblemKey | HoldKey | SetupKey | 'still_failed' | 'blurred', code = '', choices: GuidedChoice[] = []) => {
      this.logPrompt(key);
      this.send(t(`objectCapture.guided.prompts.${key}`, { code, max: MAX_STILLS }), choices);
    };
    // After the last try the line stays: the shutter now waits for the press it asks for.
    if (this.failure && (now < this.failure.until || this.failures >= MAX_AUTO_FAILURES)) { say('still_failed', this.failure.code); return; }
    const asked = this.asked(now);
    // In a tight room the product never fits: that line would hide the question for as long as it is asked.
    const waits = this.question !== null && (this.problem.shown === 'back' || this.problem.shown === 'reframe');
    if (this.problem.shown && !waits) { say(this.problem.shown); return; }
    const setup = this.signals ? setupOf(this.signals) : null;
    if (setup) { say(setup); return; }
    if (now < this.blurredUntil) { say('blurred'); return; }
    if (!asked && this.held.shown) { say(this.held.shown, '', this.modeChoices()); return; }
    this.logPrompt(asked?.key ?? (this.state.phase === 'stored' ? 'stored' : 'hold'));
    this.send(asked?.line ?? '', asked?.choices ?? this.modeChoices());
  }

  /** The diagnostics line for what is shown (only on a change of its key or the shutter's phase), with the camera's pose. */
  private logPrompt(prompt: string): void {
    const key = `${prompt}|${this.state.phase}`;
    if (key === this.lastLogged) return;
    this.lastLogged = key;
    this.recordKey = prompt;
    const pose = this.signals?.pose;
    this.deps.log?.({ event: 'prompt', prompt, shutter: this.state.phase,
      ...(pose ? { azimuth: round(pose.azimuth, 1), elevation: round(pose.elevation, 1), distance: round(pose.distance, 2) } : {}) });
  }

  private send(line: string, choices: GuidedChoice[] = []): void {
    const progress = this.progressText(), spoken = this.progressText(true);
    const dial = this.dial();
    const key = JSON.stringify([line, progress, choices, dial]);
    const recorded = JSON.stringify([this.recordKey, line, choices.map((c) => c.id)]);
    if (recorded !== this.lastRecorded) {
      this.lastRecorded = recorded;
      // Review M2: the prompt's key, never its shown line (it can carry the AI's product name).
      this.rec('prompt', { key: this.recordKey, choices: choices.map((c) => c.id), phase: this.phaseValue, shutter: this.state.phase });
    }
    if (key === this.lastSent) return;
    this.lastSent = key;
    // No "Çekilmedi": nothing is asked for that could be skipped.
    this.deps.setLine(line, progress, false, choices, dial, spoken);
  }

  /** P2.5: one recorder event (fire and forget). */
  private rec(event: string, fields: RecordFields): void {
    try { this.deps.record?.(event, fields); } catch { /* fire and forget */ }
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
    if (raw.box?.source === 'confirmed' || raw.measure === 'confirmed') {
      this.sizeConfirmed = true;
      if (raw.box?.source === 'confirmed') this.confirmedSize = { ...raw.box.size };
    }
    // Device test 2: from "Doğru" on the box is locked; the live one may jump. No box from the host (a new tap, a retry,
    // "Yeniden ölç") ends the lock; the next box is locked again.
    const restartedTurn = raw.turnGeneration !== undefined && this.turnGeneration !== null && raw.turnGeneration !== this.turnGeneration;
    if (raw.turnGeneration !== undefined) this.turnGeneration = raw.turnGeneration;
    if (!raw.box || (restartedTurn && !this.carried)) this.dropLock();
    else if (restartedTurn) { this.carried = false; this.lastAccepted = null; this.referenced = false; }
    if (this.sizeConfirmed && !this.lockedBox && raw.box) {
      // §21.3: the host's box is turned with the product; the lock is the box as locked (the turn taken back off).
      const back = raw.turn ? { yaw: -raw.turn.yaw, shiftX: -raw.turn.shiftX, shiftZ: -raw.turn.shiftZ } : null;
      const base = back ? turnedBox(raw.box, { yaw: back.yaw, shiftX: 0, shiftZ: 0 }) : raw.box;
      this.lockedBox = { ...base, centre: back ? [base.centre[0] + back.shiftX, base.centre[1], base.centre[2] + back.shiftZ] : [...base.centre] as [number, number, number] };
      this.lock += 1;
      this.lockedAt = this.deps.now();
      this.frontKnown = !this.sided || (this.fixed && raw.box.frontSource === 'prior');
    }
    this.liveTurn = raw.turn ?? null;
    if (raw.turn && !raw.turn.lost) this.lastAccepted = { yaw: raw.turn.yaw, shiftX: raw.turn.shiftX, shiftZ: raw.turn.shiftZ };
    const signals = this.lockedBox ? this.withLockedBox(raw, this.fixed ? this.lockedBox : turnedBox(this.lockedBox, raw.turn)) : raw;
    this.signals = signals;
    // The box is the host's: none while it is not found (after a retry, a tap or "Yeniden ölç"), so no still is posed
    // against an old one.
    this.box = signals.box;
    if (this.lockedBox) this.fillPoses();
    this.name();
    const now = this.deps.now();
    const speed = this.cameraSpeed(signals);
    const floor = this.liveFloor(signals, now);
    this.watchProduct(signals, now);
    this.problem = settleProblem(this.problem, problemOf(signals, { speed, floor }), now);
    this.hold = null;
    const ready = this.ready(signals, { speed, floor }, now);
    // While a photo is written nothing is held.
    if (this.state.phase !== 'capturing') this.held = settleProblem(this.held, this.hold, now);
    const next = shutter(this.state, { type: 'signals', ready, now });
    this.state = next.state;
    if (next.fire) this.fire(true);
    this.speak(now);
  }

  /**
   * Whether a photo may be taken by itself now: every gate, a view worth having, the product at rest, no failure to wait out.
   * Where that will not come by waiting, `hold` says why, so that the shutter never stops without a word.
   */
  private ready(s: CaptureSignals, facts: { speed: number | null; floor: number }, now: number): boolean {
    const bound = this.stills.length >= MAX_STILLS ? 'full'
      : this.stills.length >= MAX_AUTO_STORED || this.stills.filter((still) => this.counts(still)).length >= MAX_AUTO_STILLS ? 'only_press' : null;
    if (bound) {
      if (setupOf(s) === null) this.hold = bound;
      this.readySince = null;
      return false;
    }
    const open = Object.values(gatesOf(s, facts)).every(Boolean) && !s.capturing && this.failures < MAX_AUTO_FAILURES && !(this.failure && now < this.failure.until)
      // A blurred photo does not count as one of this view: the next one waits, so that blurred ones do not pile up.
      && now >= this.blurredUntil;
    const worth = open ? this.novelty(s, now) : null;
    if ((worth !== null && worth !== 'new') !== this.noveltyHeld) {
      this.noveltyHeld = !this.noveltyHeld;
      if (this.noveltyHeld) this.rec('shutter', { decision: 'novelty_block', view: this.liveView(s) });
    }
    // A gate that closes for a moment does not start the wait again.
    if (worth === 'alike' && !this.liveTurnKnown()) this.alikeSince ??= now;
    else if (worth !== null) this.alikeSince = null;
    if (worth !== 'new') {
      const alike = worth === 'alike' && ((this.productMovedAt > this.storedAt && now - this.productMovedAt >= ALIKE_LINE_MS)
        || (this.alikeSince !== null && now - this.alikeSince >= ALIKE_UNKNOWN_MS));
      if (worth === 'blurred' || alike) this.hold = 'only_press';
      this.readySince = null;
      return false;
    }
    this.readySince ??= now;
    if (this.fixed || this.productMoves === null) return true;
    if (now - this.readySince < PRODUCT_SETTLE_MAX_MS) return false;
    // Hands that turn it slowly are no restless picture.
    if (this.productMoves === 'turned') { this.hold = 'at_rest'; return false; }
    return true;
  }

  /** The camera's speed since the last signals (m/s); null when it cannot be told. */
  private cameraSpeed(s: CaptureSignals): number | null {
    const last = this.lastCamera;
    this.lastCamera = s.camera ? { at: s.timestamp, position: s.camera } : null;
    if (!last || !s.camera || !(s.timestamp > last.at)) return null;
    return Math.hypot(...s.camera.map((v, i) => v - last.position[i]!)) / (s.timestamp - last.at);
  }

  private liveFloor(s: CaptureSignals, now: number): number {
    this.sharpness = this.sharpness.filter((sample) => now - sample.at <= SHARPNESS_WINDOW_MS);
    if (s.sharpness !== null) this.sharpness.push({ at: now, value: s.sharpness });
    return sharpnessFloor(this.sharpness.map((sample) => sample.value));
  }

  /**
   * Notes whether the product (or what is in front of it) moved in the last second: its tracked turn, how it looks from about
   * the same place, or without a look its mask's share.
   */
  private watchProduct(s: CaptureSignals, now: number): void {
    const seen = { at: now, yaw: s.turn && !s.turn.lost ? s.turn.yaw : null, look: s.look ?? null, share: s.maskCoverage, place: this.worldPose(s) };
    this.seen = this.seen.filter((sample) => now - sample.at <= TURN_WAY_MS);
    const lately = this.seen.filter((sample) => now - sample.at <= PRODUCT_SETTLE_MS);
    const yawMoved = lately.some((past) => seen.yaw !== null && past.yaw !== null && Math.abs(deg(wrapAngle(seen.yaw - past.yaw))) > PRODUCT_TURN_DEG);
    const changed = (past: (typeof lately)[number]) => {
      if (past.place && seen.place && (poseAngle(past.place, seen.place) >= SAME_PLACE_DEG || farther(past.place.distance, seen.place.distance) >= SAME_PLACE_RATIO)) return false;
      const difference = lookDifference(past.look, seen.look);
      return difference !== null ? difference > LOOK_STILL
        : seen.share !== null && past.share !== null && farther(seen.share, past.share) > 1 + COVERAGE_CHANGE;
    };
    const restless = lately.some(changed);
    this.seen.push(seen);
    if (yawMoved || restless) this.productMovedAt = now;
    this.productMoves = yawMoved && (restless || this.oneWay()) ? 'turned' : yawMoved || restless ? 'restless' : null;
    // Turned after "Doğru" and before the first photo: nothing measures that, so the lock's front may not be the product's.
    if (!this.fixed && this.lockedBox && !this.stills.some((still) => still.lock === this.lock)
      && lately.some((past) => past.at >= this.lockedAt && changed(past))) this.frontKnown = false;
  }

  /** The yaw kept going one way over the samples: hands turning it, not a jitter. */
  private oneWay(): boolean {
    const steps: number[] = [];
    let last: number | null = null;
    for (const { yaw } of this.seen) {
      if (yaw === null || yaw === last) continue;
      if (last !== null) steps.push(wrapAngle(yaw - last));
      last = yaw;
    }
    const net = Math.abs(steps.reduce((sum, step) => sum + step, 0)), path = steps.reduce((sum, step) => sum + Math.abs(step), 0);
    return steps.length >= 2 && net >= TURN_WAY_SHARE * path;
  }

  /** The view the camera has now; null when the product's turn or its front is not known (or the product is not found). */
  private liveView(s: CaptureSignals): ViewSlot | null { return viewOfPose(s.pose, this.liveTurnKnown() && this.frontKnown); }

  /** A photo whose side says something was taken: a later lock's front cannot be taken for the product's. */
  private get sided(): boolean { return this.stills.some((still) => still.resumed || still.lock > 0); }

  /**
   * Whether the product's turn since the lock is known: always for one that stays put; else while the host measures it. OC-40:
   * a turn nobody can measure (a round or square product, too few depth points) is not known: it is never taken as the vendor
   * walking, which gave every photo the same side and stopped the shutter. Before the first photo there is nothing to
   * measure from, and the product stands as it was locked.
   */
  private liveTurnKnown(): boolean {
    if (!this.lockedBox) return false;
    if (this.fixed) return true;
    if (!this.liveTurn) return !this.signals?.turnMode;
    if (!this.liveTurn.reference) return !this.stills.some((still) => still.lock === this.lock);
    return !this.liveTurn.lost && this.liveTurn.ambiguous !== true;
  }

  /**
   * Whether the view is worth a photo by itself: `new`; `same` (a photo there is shows it, or it was just taken); `alike` (it
   * only looks the same, the turn being unknown); `blurred` (its tries all came out blurred). With the turn known: far enough
   * (an angle or a distance) from every photo that counts, and not a third one of the same view. With it not known: the
   * product looks different, or the camera stands elsewhere, than in every photo that counts. A side nobody can name never
   * holds the shutter.
   */
  private novelty(s: CaptureSignals, now: number): 'new' | 'same' | 'alike' | 'blurred' {
    const pose = s.pose, known = this.liveTurnKnown(), at = this.worldPose(s), view = this.liveView(s);
    if (!pose) return 'same';
    if (now - this.storedAt < UNKNOWN_TURN_GAP_MS && (!known || this.stills.at(-1)?.turnKnown === false)) return 'same';
    const views = this.stills.filter((still) => still.role === 'view');
    if (view && views.filter((still) => this.counts(still) && viewOfStill(still) === view).length >= MAX_AUTO_PER_VIEW) return 'same';
    const elsewhere = (from: CoveragePose, to: CoveragePose) => poseAngle(from, to) >= NOVELTY_ANGLE_DEG || farther(from.distance, to.distance) >= NOVELTY_DISTANCE_RATIO;
    const against = (still: Still): 'new' | 'same' | 'alike' => {
      if (known && still.turnKnown && still.lock === this.lock && still.pose) return elsewhere(still.pose, pose) ? 'new' : 'same';
      if (still.resumed || (still.at && at && elsewhere(still.at, at))) return 'new';
      // Two sides known by name are two views, however alike they look.
      const its = viewOfStill(still);
      if (view && its && its !== view) return 'new';
      const difference = lookDifference(still.look, s.look);
      const other = difference !== null ? difference >= LOOK_NEW
        : still.share !== null && s.maskCoverage !== null && farther(still.share, s.maskCoverage) > 1 + COVERAGE_CHANGE;
      return other ? 'new' : 'alike';
    };
    const found = views.filter((still) => this.counts(still)).map(against).find((answer) => answer !== 'new');
    if (found) return found;
    return views.filter((still) => !this.counts(still) && against(still) !== 'new').length >= MAX_BLURRED_TRIES ? 'blurred' : 'new';
  }

  /** Where the camera stands about the locked box, in the world's own axes: its movement, whatever the product or its front did. */
  private worldPose(s: CaptureSignals): CoveragePose | null {
    return this.lockedBox && s.camera ? poseFromPosition(s.camera, { centre: this.lockedBox.centre, yaw: 0 }) : null;
  }

  /**
   * The signals against the locked box: its centre, size and turn; the camera's pose from its world position when the host
   * sends it (else the host's, which a current host computes against the same locked box); the live box kept as `liveBox`.
   */
  private withLockedBox(raw: CaptureSignals, locked: SignalBox): CaptureSignals {
    const pose = raw.camera ? poseFromPosition(raw.camera, locked) : raw.pose;
    return { ...raw, box: locked, liveBox: raw.liveBox ?? (raw.box && raw.box !== locked ? raw.box : null), pose: pose ?? null, aim: raw.aim };
  }

  /**
   * Stills without a pose get it once the box is locked (the world frame is the draft's after relocalisation). OC-14 Finding
   * B, OC-40: a resumed still is posed only against a lock that kept the capture's front (`frontSource: 'prior'`, a product
   * that stays put); against any other it would be named in a new front, so it is kept as an earlier epoch's: its stored
   * label, no pose.
   */
  private fillPoses(): void {
    for (const still of this.stills) {
      // Flow v3 review (finding 3): a still of an earlier turn epoch is never posed against this lock (it has no transform).
      if (still.pose !== null || !still.transform || still.earlierEpoch) continue;
      if (still.resumed && !this.frontKnown) {
        still.earlierEpoch = true;
        still.transform = null;
        still.azimuthKnown = false;
        still.storedFace = still.keptFace ?? null;
        continue;
      }
      still.pose = poseFromTransform(still.transform, this.lockedBox!);
      still.turnKnown = this.fixed;
      still.lock = this.fixed ? this.lock : 0;
      still.azimuthKnown = still.turnKnown && this.frontKnown;
      // A view an earlier session decided keeps its label in the manifest too: it may be the vendor's.
      if (still.keptView == null) this.writeLabel(still);
    }
  }

  /**
   * §21.3: the box a new still is posed against and whether the product's turn is known: for one that stays put the lock,
   * known; else the lock turned by the still's own alignment when it was accepted. An alignment refused or ambiguous leaves
   * it unknown and (flow v3 review, finding 5) poses the still against the last accepted turn, never the refused one. OC-40:
   * so does none at all while the host follows the turn (too few depth points: nobody saw whether it was turned).
   */
  private stillBox(turn: StillTurn | null): { box: SignalBox | null; known: boolean } {
    if (!this.lockedBox) return { box: this.box, known: false };
    if (this.fixed) return { box: this.lockedBox, known: true };
    if (!turn) return { box: turnedBox(this.lockedBox, this.liveTurn), known: !this.liveTurn && !this.signals?.turnMode };
    if (!turn.accepted || turn.ambiguous === true) return { box: turnedBox(this.lockedBox, this.lastAccepted), known: false };
    this.lastAccepted = { yaw: turn.yaw, shiftX: turn.shiftX, shiftZ: turn.shiftZ };
    // The host counts the turn from this photo: with one before it that it could not measure, the product may have been turned
    // in between, and the lock's front is no longer the product's.
    if (!this.referenced && this.stills.some((still) => still.lock === this.lock)) this.frontKnown = false;
    this.referenced = true;
    return { box: turnedBox(this.lockedBox, turn), known: true };
  }

  /** The lock ends: the next one has its own front. */
  private dropLock(): void {
    this.lockedBox = null;
    this.lastAccepted = null;
    this.referenced = false;
    this.carried = false;
  }

  /**
   * The vendor's "Ön" or "Arka" about a photo names the front of its lock, when nobody knew it: the box has four sides, the
   * answer says which one is the front. A side or a diagonal does not: left and right are easily mixed up, and one mix-up would
   * rename every photo of the lock. Every photo of the lock whose turn was measured then has its side.
   */
  private anchor(still: Still, view: ViewSlot): void {
    const at = view === 'FRONT' ? 0 : view === 'BACK' ? 180 : null;
    if (this.frontKnown || !this.lockedBox || at === null || !still.pose || !still.turnKnown || still.lock !== this.lock || still.framed === false) return;
    const off = deg(wrapAngle(((still.pose.azimuth - at) * Math.PI) / 180));
    const quarters = Math.round(off / 90);
    if (Math.abs(off - quarters * 90) > ANCHOR_TOLERANCE_DEG) return;
    this.lockedBox = frontTurned(this.lockedBox, quarters);
    this.frontKnown = true;
    for (const other of this.stills) {
      if (other.lock !== this.lock || !other.pose) continue;
      other.pose = { ...other.pose, azimuth: deg(wrapAngle(((other.pose.azimuth - quarters * 90) * Math.PI) / 180)) };
      other.azimuthKnown = other.turnKnown;
      this.writeLabel(other);
    }
    if (this.question && viewOfStill(this.question.still) !== null) this.question = null;
  }

  /**
   * §21.2: the still's label into its manifest frame when it changed (the vendor's answer, the AI's face or the phone's
   * estimate), with a diagnostics line: the frame, the face, where it came from and the AI's confidence.
   */
  private writeLabel(still: Still): void {
    const own = still.vendorView ? faceOfView(still.vendorView) : null;
    const label: StillLabel = own ? { face: own, confidence: null, source: 'phone' } : stillLabel(still, this.aiLeftRight());
    const key = labelKey(label);
    if (still.written === key) return;
    still.written = key;
    const frame = manifestFace(label);
    this.decided.set(still.index, { index: still.index, face: frame.face, faceConfidence: frame.confidence });
    void (this.deps.setFrameLabel?.(still.index, frame.face, frame.confidence) ?? Promise.resolve(false)).catch(() => false);
    this.deps.log?.({ event: 'label', frame: still.index, face: frame.face, labelSource: label.source,
      ...(frame.confidence !== null ? { faceConfidence: round(frame.confidence, 3) } : {}) });
  }

  /** A new ARKit session: the old world's box goes, and a still not posed yet is never posed against the new world's box. */
  private newWorld(): void {
    this.box = null;
    this.dropLock();
    this.lastCamera = null;
    this.seen = [];
    for (const still of this.stills) {
      still.at = null;
      if (still.pose === null) still.transform = null;
    }
  }

  // MARK: - Actions

  onAction(action: GuidedAction, detail?: GuidedActionDetail): void {
    this.rec('action', { action, ...(detail?.id ? { id: detail.id } : {}), ...(detail?.size ? { size: { ...detail.size } } : {}), phase: this.phaseValue });
    // A new tap: the host finds the box again (and locks it again with a confirmed size); so does JS.
    if (action === 'productPicked') { this.dropLock(); return; }
    if (action === 'sizeConfirmed') {
      if (detail?.size) { this.confirmedSize = { ...detail.size }; this.sizeConfirmed = true; }
      return;
    }
    if (action === 'choice') { if (detail?.id) this.choose(detail.id); return; }
    // "Deklanşör" takes a photo whatever the gates say; not while the AR measure lines wait for "Doğru" (nor does the host).
    if (action !== 'shutter' || this.signals?.measure === 'measuring') return;
    const next = shutter(this.state, { type: 'manual', now: this.deps.now() });
    this.state = next.state;
    if (next.fire) {
      this.failure = null;
      this.failures = 0;
      this.fire(false);
    }
  }

  private choose(id: string): void {
    if (id === 'mode:walk' || id === 'mode:both') {
      this.changeMode(id === 'mode:walk' ? 'walk' : 'both');
      void (this.deps.setTurnMode?.(this.turnModeValue) ?? Promise.resolve(false)).catch(() => false);
    } else if (id.startsWith('view:')) {
      // The photo the buttons stood for, also when the next one was taken meanwhile.
      const still = this.stills.find((s) => id.startsWith(`view:${s.index}:`));
      const view = still && this.answersFor(still).find((slot) => choiceOfView(still.index, slot) === id);
      if (!still || !view) return;
      if (this.question?.still === still) {
        if (this.deps.now() - this.question.since < VIEW_ANSWER_MIN_MS) return;
        this.question = null;
      }
      still.vendorView = view;
      this.rec('view', { index: still.index, view, source: 'vendor' });
      this.anchor(still, view);
      this.writeLabel(still);
      this.keep();
    } else if (id === 'confirm' && this.phaseValue === 'proposal' && this.answer && this.answer.template !== 'none') {
      this.confirmTemplate(this.answer.template, this.answer.parts);
    } else if (id === 'change' && this.phaseValue === 'proposal') {
      this.phaseValue = 'choosing';
    } else if (id.startsWith('template:') && this.phaseValue === 'choosing') {
      const chosen = id.slice('template:'.length);
      // OC-14 template optional: "Başka bir ürün" goes on without a template (with the AI's parts when it named some).
      if (chosen === 'none') this.confirmNoTemplate(this.answer?.parts ?? null);
      else if ((PRODUCT_CAPTURE_TEMPLATES as readonly string[]).includes(chosen)) {
        // The AI's parts stand when the vendor picks the template it named; another template brings its own parts.
        this.confirmTemplate(chosen as ProductCaptureTemplateId, this.answer && this.answer.template === chosen ? this.answer.parts : null);
      }
    }
    this.speak(this.deps.now());
  }

  /**
   * "Ürün yerinden oynamaz" and back. The host starts the turn again, about the box as it was first locked. A product that was
   * turned and now stays put keeps that turn when it is known: the lock is carried, turned with it. Otherwise, and back in
   * the vendor's hands, the front is not known any more.
   */
  private changeMode(mode: TurnMode): void {
    if (mode === this.turnModeValue) return;
    const known = this.liveTurnKnown();
    this.turnModeValue = mode;
    if (!this.lockedBox) return;
    if (mode === 'walk' && !known) { this.dropLock(); return; }
    this.lockedBox = mode === 'walk' ? turnedBox(this.lockedBox, this.liveTurn) : this.lockedBox;
    this.lastAccepted = null;
    this.referenced = false;
    this.carried = true;
    if (mode !== 'walk' && this.sided) { this.lock += 1; this.frontKnown = false; }
  }

  /** The AI calls this capture made so far, earlier sessions' included. */
  get aiCalls(): number { return this.guideCalls + this.nameCalls; }

  private keep(): void {
    try { this.deps.keep?.(this.views, this.aiCalls); } catch { /* the capture goes on */ }
  }

  private confirmTemplate(templateId: ProductCaptureTemplateId, parts: readonly string[] | null): void {
    this.templateId = templateId;
    this.templateConfirmed = true;
    this.aiParts = parts && parts.length > 0 ? [...parts] : null;
    void (this.deps.setTemplate?.(templateId) ?? Promise.resolve(false)).catch(() => false);
    this.phaseValue = 'shooting';
  }

  /** OC-14 template optional: the header keeps its placeholder `templateId` unconfirmed. */
  private confirmNoTemplate(parts: readonly string[] | null): void {
    this.templateNone = true;
    this.aiParts = parts && parts.length > 0 ? [...parts] : null;
    void (this.deps.setNoTemplate?.() ?? Promise.resolve(false)).catch(() => false);
    this.phaseValue = 'shooting';
  }

  // MARK: - Stills

  private fire(auto: boolean): void {
    const s = this.signals;
    // Only a press can have the product not wholly inside the frame: near it is a detail, else nobody can say what it shows.
    const framed = auto || (s !== null && isFramed(s));
    const detail = !framed && s !== null && isNear(s);
    const view = detail ? 'CLOSEUP' : s && framed ? this.liveView(s) : null;
    const role = detail ? 'closeup' as const : 'view' as const;
    const target = targetOfView(view);
    const live = this.sharpness.map((sample) => sample.value);
    const shot = { look: s?.look ?? null, at: s ? this.worldPose(s) : null, share: s?.maskCoverage ?? null, live, framed, auto };
    this.rec('shutter', { decision: auto ? 'auto' : 'press', target, role, view, stills: this.stills.length });
    this.deps.capture({ target, role, part: null, auto }).then((value) => {
      this.state = shutter(this.state, { type: 'stored', now: this.deps.now() }).state;
      this.failure = null;
      this.failures = 0;
      this.stored(value as Partial<GuidedStill> | null, role, target, shot);
    }, (error: unknown) => {
      // OC-12 §19: the capture goes on; the line shows the reason's code, and after it the shutter tries again.
      const now = this.deps.now();
      this.state = shutter(this.state, { type: 'failed', now }).state;
      const code = guidedErrorCode(error, 'CAPTURE_FAILED');
      this.failure = { code, until: now + STILL_FAILED_LINE_MS };
      this.failures += 1;
      this.deps.log?.({ event: 'stillFailed', code });
      this.rec('shutter', { decision: 'failed', code });
      this.speak(now);
    });
  }

  private stored(value: Partial<GuidedStill> | null, role: 'view' | 'closeup', target: string, shot: Pick<Still, 'look' | 'at' | 'share'> & { live: readonly number[]; framed: boolean; auto: boolean }): void {
    const result = value ?? {};
    const transform = Array.isArray(result.transform) && result.transform.length === 16 ? result.transform : null;
    const turn = result.turn ?? null;
    const posed = this.stillBox(turn);
    const pose = transform && posed.box ? poseFromTransform(transform, posed.box) : (this.signals?.pose ?? null);
    const { live, framed, auto, ...seen } = shot;
    // The photo's own mask, when it has one, over the last preview's.
    const inside = framed && (auto || typeof result.maskMargin !== 'number' || result.maskMargin >= MIN_MASK_MARGIN);
    const sharpness = typeof result.sharpness === 'number' ? result.sharpness : (this.signals?.sharpness ?? 0);
    const still: Still = {
      index: Number.isInteger(result.index) ? result.index! : this.stills.length, role, pose, transform,
      turnKnown: posed.known, azimuthKnown: posed.known && this.frontKnown, lock: this.lockedBox && pose ? this.lock : 0,
      ...(role === 'view' && !inside ? { framed: false } : {}),
      sharpness, floor: sharpnessFloor(live.length > 0 ? live : [sharpness]), hasMask: result.mask === true, ...seen,
    };
    const now = this.deps.now();
    this.storedAt = now;
    this.stills.push(still);
    this.rec('still', { index: still.index, target: result.target ?? target, role, transform, turn, sharpness: still.sharpness,
      maskMargin: typeof result.maskMargin === 'number' ? result.maskMargin : null, mask: result.mask === true, depth: result.depth === true,
      measuredSize: result.measuredSize ?? null, view: viewOfStill(still) });
    // §21.2: the still is labelled at once (the phone's estimate; the AI's face replaces it when it comes).
    this.writeLabel(still);
    // The question was about the photo before this one.
    this.question = null;
    if (!this.counts(still)) this.blurredUntil = now + BLURRED_LINE_MS;
    // The first two views go with the name call; a later one to the AI only when the phone cannot say what it shows, or for a
    // view it is the first of. Never a close detail. What the AI will not answer, the vendor is asked.
    this.name();
    if (this.wantsGuide(still)) { this.guideQueue.push(still); this.guideNext(); } else if (!this.forName(still)) this.askView(still);
    this.keep();
    this.speak(now);
  }

  /** Asks the vendor which side the photo shows, when it is the last one and nobody can say. */
  private askView(still: Still): void {
    if (still !== this.stills.at(-1) || still.role !== 'view' || !this.counts(still) || viewOfStill(still) !== null) return;
    const now = this.deps.now();
    this.question = { still, since: now, until: now + VIEW_QUESTION_MS };
  }

  // MARK: - The AI (the test build; the vendor build has no AI deps)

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

  /** The photo goes (or went, unanswered yet) with the name call: one of the first two views with a mask. */
  private forName(still: Still): boolean {
    if (this.named ? this.phaseValue !== 'recognising' : this.templateDecided || !this.deps.aiImage || !this.deps.recognise || this.aiOff || this.guideCalls >= MAX_GUIDE_CALLS) return false;
    const views = this.stills.filter((s) => s.role === 'view' && this.counts(s) && s.hasMask);
    return views.includes(still) && views.indexOf(still) < 2;
  }

  /** The name call, once there are two views that count; the shutter goes on meanwhile. */
  private name(): void {
    if (this.named || this.templateDecided || !this.box) return;
    const counted = this.stills.filter((s) => s.role === 'view' && this.counts(s));
    if (counted.length < 2) return;
    this.named = true;
    // CLO (c): only views with a product mask (the host crops them to the product); the server takes one or two.
    const views = counted.filter((s) => s.hasMask).slice(0, 2);
    const { aiImage, recognise } = this.deps;
    if (!aiImage || !recognise || this.aiOff || this.guideCalls >= MAX_GUIDE_CALLS || views.length === 0) {
      if (views.length === 0) this.deps.log?.({ event: 'ai', kind: 'recognise', ok: false, ms: 0, code: 'NO_MASK' });
      else this.aiUnreachable = true;
      this.phaseValue = 'choosing';
      return;
    }
    this.phaseValue = 'recognising';
    this.nameCalls += 1;
    const started = this.deps.now();
    void this.track(Promise.all(views.map((s) => aiImage(s.index)))
      .then((images) => recognise(images, { ...this.deps.hints }, this.confirmedSize)))
      .then((reply) => {
        this.logAi('recognise', started, reply);
        // §21.2: one face per image in the order sent.
        reply.answer.faces.forEach((face, i) => {
          const still = views[i];
          if (!still) return;
          still.aiFace = { face: face.face, confidence: face.faceConfidence };
          this.writeLabel(still);
        });
        this.answer = reply.answer;
        // OC-14 template optional (owner answer a): no template found: the capture goes on without asking.
        if (reply.answer.template === 'none') this.confirmNoTemplate(reply.answer.parts);
        else this.phaseValue = 'proposal';
        for (const still of views) this.askView(still);
        this.keep();
        this.speak(this.deps.now());
      }, (error: unknown) => {
        this.logAi('recognise', started, null, error);
        if (aiTurnedOff(error)) this.aiOff = true;
        this.aiUnreachable = true;
        this.phaseValue = 'choosing';
        for (const still of views) this.askView(still);
        this.keep();
        this.speak(this.deps.now());
      });
  }

  private wantsGuide(still: Still): boolean {
    if (!this.deps.guideAi || !this.deps.aiImage || this.aiOff || !still.hasMask || still.role !== 'view' || !this.counts(still)) return false;
    // The name call answers for the photos it takes.
    if (this.forName(still)) return false;
    if (this.guideCalls + this.guideQueue.length >= MAX_GUIDE_CALLS) return false;
    const view = viewOfStill(still);
    return view === null || !this.stills.some((s) => s !== still && this.counts(s) && viewOfStill(s) === view);
  }

  /** One call at a time; the photos wait their turn, the shutter does not. */
  private guideNext(): void {
    const { aiImage, guideAi } = this.deps;
    if (this.guiding || !aiImage || !guideAi) return;
    if (this.aiOff) {
      const left = this.guideQueue;
      this.guideQueue = [];
      for (const still of left) this.askView(still);
      return;
    }
    const still = this.guideQueue.shift();
    if (!still) return;
    this.guiding = true;
    this.guideCalls += 1;
    this.keep();
    const started = this.deps.now();
    const after = () => {
      this.guiding = false;
      this.askView(still);
      this.keep();
      this.guideNext();
      this.speak(this.deps.now());
    };
    void this.track(aiImage(still.index)
      .then((image) => guideAi(image, this.guideSnapshot(still), this.parts, this.answer?.product ?? null)))
      .then((reply) => {
        this.logAi('guide', started, reply);
        this.guideFailures = 0;
        still.ai = { blurred: reply.answer.blurred, partsSeen: reply.answer.partsSeen };
        still.aiFace = { face: reply.answer.face, confidence: reply.answer.faceConfidence };
        this.writeLabel(still);
        this.rec('view', { index: still.index, view: viewOfStill(still), source: 'ai' });
        if (reply.answer.blurred && still === this.stills.at(-1)) this.blurredUntil = this.deps.now() + BLURRED_LINE_MS;
        after();
      }, (error: unknown) => {
        this.logAi('guide', started, null, error);
        // The host refusing a still without a mask (NO_MASK) is no failure of the AI.
        if (aiErrorCode(error) !== 'NO_MASK') this.guideFailures += 1;
        if (aiTurnedOff(error) || this.guideFailures >= MAX_GUIDE_FAILURES) this.aiOff = true;
        after();
      });
  }

  /** §23 P1.5: the sides and parts seen so far, the still's own side (its phone label) among them. */
  private guideSnapshot(still: Still): { sidesSeen: ProductCaptureSide[]; partsSeen: string[] } {
    const own = new Set<ProductCaptureSide>([...this.taken].flatMap((view) => faceOfView(view) ?? []));
    const phone = phoneFace(still);
    if (phone) own.add(phone);
    const order: readonly ProductCaptureSide[] = ['front', 'right', 'back', 'left', 'top', 'bottom'];
    return { sidesSeen: order.filter((side) => own.has(side)), partsSeen: [...new Set(this.stills.flatMap((s) => [...(this.counts(s) ? s.ai?.partsSeen ?? [] : [])]))] };
  }
}
