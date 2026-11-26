import { aiTurnedOff, captureAiErrorCode, type AiImage, type AiTemplate, type CaptureAiReply, type GuideAnswer, type RecogniseAnswer } from './captureAi';
import {
  coverage, nextRequest, notShotTargetsOf, poseFromTransform, requestStep, stillCounts, type Coverage, type CoverageRequest, type CoverageStill,
} from './coverage';
import { PRODUCT_CAPTURE_TEMPLATES, type ProductCaptureSide, type ProductCaptureSize, type ProductCaptureTemplateId } from './depthCapture';
import { guide, parseSignals, promptFor, shutter, SHUTTER_START, type CaptureSignals, type PromptKey, type ShutterState } from './guidance';
import type { DiagnosticsValue, GuidedAction, GuidedActionDetail, GuidedChoice, GuidedStill } from './guidedCapture';
import { templateRoles, type ShotStep } from './shotPlan';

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
 * Its effects are injected, so it is tested without the native host or the network.
 */
export type GuidedControllerDeps = {
  /** Translated text (i18next's `t`). */
  t(key: string, options?: Record<string, unknown>): string;
  setLine(line: string, progress: string, notShotEnabled: boolean, choices: GuidedChoice[]): void;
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
  /** §20: the native header's template, the manifest's unseen sides and the host's own end. */
  setTemplate?(templateId: ProductCaptureTemplateId): Promise<boolean>;
  setUnseen?(sides: ProductCaptureSide[]): Promise<boolean>;
  end?(kind: 'finished' | 'cancelled' | 'paused'): Promise<boolean>;
  /** §20.3: a stored still's crop for the AI, and the two calls. Absent: the rules and the chips only. */
  aiImage?(index: number): Promise<AiImage>;
  recognise?(images: AiImage[], hints: Record<string, string>, confirmedSize: ProductCaptureSize | null): Promise<CaptureAiReply<RecogniseAnswer>>;
  guideAi?(image: AiImage, coverage: { sidesSeen: ProductCaptureSide[]; partsSeen: string[] }, parts: string[], product: string | null): Promise<CaptureAiReply<GuideAnswer>>;
};

/** A resumed draft's stored still: its pose is found once the box is known again. */
export type ResumedStill = { index: number; role: 'view' | 'closeup'; sharpness: number; mask: boolean; transform: number[] | null };

export type GuidedStart = {
  templateId: ProductCaptureTemplateId;
  /** The vendor confirmed the template already (a resumed draft): no name call. */
  templateConfirmed: boolean;
  againstWall: boolean;
  bottomVisible: boolean;
  /** The size was confirmed in AR in an earlier session (a resumed draft). */
  sizeConfirmed?: boolean;
  stills?: readonly ResumedStill[];
};

export type ControllerPhase = 'shooting' | 'recognising' | 'proposal' | 'choosing' | 'noTemplate' | 'finishing' | 'ended';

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

/** OC-12 §19: a failed still's line (with its code) stays this long before the guidance speaks again (ms). */
export const STILL_FAILED_LINE_MS = 4000;
/** OC-12 §20.2: after a blurred still, "biraz daha sabit" stays this long (ms). */
export const BLURRED_LINE_MS = 3000;
/** OC-12 §20.1: the guidance call's answer counts only within this time of the still (ms); the shutter waits for it. */
export const GUIDE_WAIT_MS = 4000;
/** After this many guidance calls in a row without an answer, the capture stops calling (offline). */
export const MAX_GUIDE_FAILURES = 2;

const OPENING: readonly CoverageRequest[] = [{ side: 'front' }, { opening: 'three_quarter' }];

/** `hasMask`: the host stored a product mask with the still (its AI crop can be made; CLO row (c)). */
type Still = CoverageStill & { transform: number[] | null; hasMask: boolean };

export class GuidedController {
  private state: ShutterState = SHUTTER_START;
  private failure: { code: string; until: number } | null = null;
  private autoDisarmed = false;
  private lastLogged = '';
  private sizeAccepted = false;
  private lastPrompt: PromptKey | null = null;
  private lastSent = '';
  private phaseValue: ControllerPhase = 'shooting';
  private templateId: ProductCaptureTemplateId;
  private templateConfirmed: boolean;
  private aiParts: string[] | null = null;
  private answer: RecogniseAnswer | null = null;
  private aiUnreachable = false;
  private aiOff = false;
  private guideFailures = 0;
  private pendingGuide: { still: Still; until: number } | null = null;
  /** The host's ARKit session number last seen in the signals (null before one, or from an older host). */
  private segment: number | null = null;
  private blurredUntil = 0;
  private readonly stills: Still[];
  private storedThisRun = 0;
  private openingDone = 0;
  private request: CoverageRequest = OPENING[0]!;
  private skippedSides: ProductCaptureSide[] = [];
  private skippedParts: string[] = [];
  private box: CaptureSignals['box'] = null;
  private signals: CaptureSignals | null = null;
  private confirmedSize: ProductCaptureSize | null = null;
  private sizeConfirmed: boolean;
  private photoRoute = false;

  constructor(private readonly start: GuidedStart, private readonly deps: GuidedControllerDeps) {
    this.templateId = start.templateId;
    this.templateConfirmed = start.templateConfirmed;
    this.sizeConfirmed = start.sizeConfirmed === true;
    this.stills = (start.stills ?? []).map((s) => ({ index: s.index, role: s.role, sharpness: s.sharpness, maskInside: s.mask, pose: null,
      measuredSize: null, transform: s.transform, hasMask: s.mask }));
    // A resumed capture past its opening goes on from its coverage.
    const views = this.stills.filter((s) => s.role === 'view' && stillCounts(s)).length;
    this.openingDone = Math.min(OPENING.length, views);
    this.request = this.ruleNext();
  }

  get phase(): ControllerPhase { return this.phaseValue; }
  get shutterState(): ShutterState { return this.state; }
  /** The template the capture uses now and whether the vendor confirmed it. */
  get template(): { id: ProductCaptureTemplateId; confirmed: boolean } { return { id: this.templateId, confirmed: this.templateConfirmed }; }
  /** The vendor chose the photo route (no template fits): the screen then points to it. */
  get photoRouteChosen(): boolean { return this.photoRoute; }
  get currentRequest(): CoverageRequest { return this.request; }
  get parts(): string[] { return this.aiParts ?? templateRoles(this.templateId); }

  get coverage(): Coverage {
    return coverage(this.stills, { againstWall: this.start.againstWall, bottomVisible: this.start.bottomVisible, sizeConfirmed: this.sizeConfirmed,
      templateId: this.templateConfirmed ? this.templateId : null, parts: this.templateConfirmed ? this.parts : [], skippedSides: this.skippedSides,
      skippedParts: this.skippedParts, aiOff: this.aiOff, aiPending: this.pendingGuide?.still.index ?? null });
  }

  // MARK: - Lines

  /** What a step shoots: the side, the three-quarter view or a part. */
  private what(step: ShotStep): string {
    const { t } = this.deps;
    if (step.part) return t('objectCapture.guided.partRequest', { part: t(`objectCapture.guided.roles.${step.part}`) });
    if (step.id === 'three_quarter') return t('objectCapture.guided.steps.three_quarter');
    return t(`objectCapture.guided.sides.${step.id}`);
  }

  /** The line for a step and prompt: what to shoot, then what to do. */
  line(step: ShotStep | null, prompt: PromptKey | 'complete' | 'still_failed' | 'press_shutter' | 'blurred', code = ''): string {
    const { t } = this.deps;
    if (!step && prompt === 'still_failed') return t('objectCapture.guided.prompts.still_failed', { code });
    if (!step || prompt === 'complete') return t('objectCapture.guided.prompts.complete');
    if (prompt === 'measure') return t('objectCapture.guided.prompts.measure');
    return `${this.what(step)}: ${t(`objectCapture.guided.prompts.${prompt}`, { code })}`;
  }

  private progressLine(): string {
    const cov = this.coverage;
    return this.deps.t('objectCapture.guided.coverageProgress', { count: cov.stills, max: 24, seen: cov.requiredSides.length - cov.missingSides.length,
      required: cov.requiredSides.length });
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
      case 'noTemplate':
        return { key: 'no_template', line: t('objectCapture.guided.noTemplate'),
          choices: [choice('photo', t('objectCapture.guided.choices.photo')), choice('change', t('objectCapture.guided.choices.change'))] };
      case 'finishing': case 'ended':
        return { key: 'finishing', line: t(this.photoRoute ? 'objectCapture.guided.photoRouteEnding' : 'objectCapture.guided.finishing'), choices: [] };
      default:
        return { key: 'complete', line: t('objectCapture.guided.prompts.complete'), choices: [] };
    }
  }

  /** The diagnostics line for the key shown (only on a change of the key, the shutter phase or the step). */
  private logPrompt(stepId: string | null, prompt: string): void {
    const key = `${prompt}|${this.state.phase}|${stepId ?? ''}`;
    if (key === this.lastLogged) return;
    this.lastLogged = key;
    this.deps.log?.({ event: 'prompt', prompt, shutter: this.state.phase, ...(stepId ? { step: stepId } : {}) });
  }

  private send(line: string, choices: GuidedChoice[] = []): void {
    const progress = this.progressLine();
    const shooting = this.phaseValue === 'shooting';
    const key = JSON.stringify([line, progress, shooting, choices]);
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.deps.setLine(line, progress, shooting, choices);
  }

  /** Shows the current phase's line (and logs its key) when not shooting. */
  private showPhase(): void {
    const shown = this.phaseLine();
    this.logPrompt(null, shown.key);
    this.send(shown.line, shown.choices);
  }

  // MARK: - Signals

  onSignals(body: unknown): void {
    const signals = parseSignals(body);
    if (!signals) return;
    this.signals = signals;
    // "Tekrar dene" after an ARKit failure starts a new session in a new world frame.
    if (typeof signals.segment === 'number') {
      if (this.segment !== null && signals.segment !== this.segment) this.newWorld();
      this.segment = signals.segment;
    }
    // The box is the host's: none while it is not found (after a retry, a tap or "Yeniden ölç"), so no still is posed
    // against an old one.
    this.box = signals.box;
    if (this.box) this.fillPoses();
    if (signals.box?.source === 'confirmed' || signals.measure === 'confirmed') {
      this.sizeConfirmed = true;
      if (signals.box?.source === 'confirmed') this.confirmedSize = { ...signals.box.size };
    }
    // A resumed draft past its opening without a confirmed template is named as soon as the capture runs.
    if (this.phaseValue === 'shooting' && !this.templateConfirmed && this.openingDone >= OPENING.length && this.countingViews() >= 2) {
      this.startRecognise();
    }
    // A guidance answer not in within its time: the rules decide (and may end the capture).
    this.expireGuide();
    if (this.phaseValue !== 'shooting') { this.showPhase(); return; }
    const step = requestStep(this.request);
    const guidance = guide(step, signals, this.sizeAccepted);
    const now = this.deps.now();
    // The shutter waits while the guidance call is out (its answer may change the next view), and after a failed still.
    const waiting = this.pendingGuide !== null && now < this.pendingGuide.until;
    const next = shutter(this.state, { type: 'signals', ready: guidance.ready && !this.autoDisarmed && !waiting, now });
    this.state = next.state;
    if (next.fire) this.fire(step, next.fire.auto);
    this.lastPrompt = guidance.prompt;
    if (this.failure && now < this.failure.until && this.state.phase !== 'capturing') {
      this.logPrompt(step.id, 'still_failed');
      this.send(this.line(step, 'still_failed', this.failure.code));
      return;
    }
    const prompt = promptFor(guidance, this.state);
    let shown: PromptKey | 'press_shutter' | 'blurred' = this.autoDisarmed && prompt === 'hold' && guidance.ready ? 'press_shutter' : prompt;
    if (now < this.blurredUntil && this.state.phase !== 'capturing' && this.state.phase !== 'stored' && prompt !== 'measure') shown = 'blurred';
    this.logPrompt(step.id, shown);
    if (prompt === 'size_check' && signals.box && this.deps.declared) {
      // §19: the question shows both sizes and the difference, so the vendor can tell a wrong box from a wrong size.
      this.send(`${this.what(step)}: ${this.deps.t('objectCapture.guided.prompts.size_check_numbers', sizeCheckNumbers(signals.box.size, this.deps.declared))}`);
      return;
    }
    this.send(this.line(step, shown));
  }

  /** Resumed stills get their pose once the box is known again (the world frame is the draft's after relocalisation). */
  private fillPoses(): void {
    if (!this.box) return;
    for (const still of this.stills) {
      if (still.pose === null && still.transform) still.pose = poseFromTransform(still.transform, this.box);
    }
  }

  /**
   * A new ARKit session: the old world's box goes, the stills so far leave the size window (their depth boxes were
   * measured in the old world) and a still not posed yet is never posed against the new world's box.
   */
  private newWorld(): void {
    this.box = null;
    for (const still of this.stills) {
      still.measuredSize = null;
      if (still.pose === null) still.transform = null;
    }
  }

  private countingViews(): number {
    return this.stills.filter((s) => s.role === 'view' && stillCounts(s)).length;
  }

  // MARK: - Actions

  onAction(action: GuidedAction, detail?: GuidedActionDetail): void {
    if (action === 'productPicked') { this.sizeAccepted = false; return; }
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
    if (id === 'confirm' && this.phaseValue === 'proposal' && this.answer && this.answer.template !== 'none') {
      this.confirmTemplate(this.answer.template, this.answer.parts);
    } else if (id === 'change' && (this.phaseValue === 'proposal' || this.phaseValue === 'noTemplate')) {
      this.phaseValue = 'choosing';
      this.showPhase();
    } else if (id.startsWith('template:') && this.phaseValue === 'choosing') {
      const chosen = id.slice('template:'.length);
      if (chosen === 'none') { this.phaseValue = 'noTemplate'; this.showPhase(); }
      else if ((PRODUCT_CAPTURE_TEMPLATES as readonly string[]).includes(chosen)) {
        // The AI's parts stand when the vendor picks the template it named; another template brings its own parts.
        const parts = this.answer && this.answer.template === chosen ? this.answer.parts : null;
        this.confirmTemplate(chosen as ProductCaptureTemplateId, parts);
      }
    } else if (id === 'photo' && this.phaseValue === 'noTemplate') {
      // The measured route cannot model it: the capture is paused, so its stills (a resumed draft's earlier ones too)
      // stay as a draft the vendor can resume or delete, and the screen points to the photo route.
      this.photoRoute = true;
      this.phaseValue = 'ended';
      this.showPhase();
      void (this.deps.end?.('paused') ?? Promise.resolve(false)).catch(() => false);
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

  /** A new request (stored or not shot): the auto-shutter is armed again. */
  private stepChanged(): void { this.autoDisarmed = false; this.failure = null; }

  // MARK: - Stills

  /** One still for the current request. */
  private fire(step: ShotStep, auto: boolean): void {
    const request = this.request;
    this.deps.capture({ target: step.target, role: step.role, part: step.part, auto }).then((value) => {
      this.state = shutter(this.state, { type: 'stored', now: this.deps.now() }).state;
      this.stepChanged();
      this.stored(value as Partial<GuidedStill> | null, step, request);
    }, (error: unknown) => {
      // OC-12 §19: the capture goes on; the line shows the reason's code and the auto-shutter waits for the vendor.
      const now = this.deps.now();
      this.state = shutter(this.state, { type: 'failed', now }).state;
      const code = guidedErrorCode(error, 'CAPTURE_FAILED');
      this.failure = { code, until: now + STILL_FAILED_LINE_MS };
      this.autoDisarmed = true;
      this.deps.log?.({ event: 'stillFailed', code, step: step.id });
      this.send(this.line(step, 'still_failed', code));
    });
  }

  private stored(value: Partial<GuidedStill> | null, step: ShotStep, request: CoverageRequest): void {
    const result = value ?? {};
    const transform = Array.isArray(result.transform) && result.transform.length === 16 ? result.transform : null;
    const pose = transform && this.box ? poseFromTransform(transform, this.box) : (this.signals?.pose ?? null);
    const margin = typeof result.maskMargin === 'number' ? result.maskMargin : null;
    const still: Still = {
      index: Number.isInteger(result.index) ? result.index! : this.stills.length,
      role: step.role,
      sharpness: typeof result.sharpness === 'number' ? result.sharpness : (this.signals?.sharpness ?? 0),
      maskInside: margin !== null ? margin > 0 : result.mask === true,
      pose, measuredSize: result.measuredSize ?? this.signals?.measuredSize ?? null, transform, hasMask: result.mask === true,
    };
    this.stills.push(still);
    this.storedThisRun += 1;
    const counts = stillCounts(still);
    if (!counts) this.blurredUntil = this.deps.now() + BLURRED_LINE_MS;
    // The opening's request is done with a still that counts.
    if (this.openingDone < OPENING.length && counts && JSON.stringify(request) === JSON.stringify(OPENING[this.openingDone])) this.openingDone += 1;
    if (!this.templateConfirmed) {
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

  /** The rules' next request (the opening first, while the template is not confirmed). */
  private ruleNext(last: Still | null = null): CoverageRequest {
    if (!this.templateConfirmed && this.openingDone < OPENING.length) {
      if (last && !stillCounts(last)) return this.request;
      const next = OPENING[this.openingDone]!;
      if ('side' in next && this.skippedSides.includes(next.side)) return OPENING[1]!;
      return next;
    }
    return nextRequest(this.coverage, { azimuth: this.signals?.pose?.azimuth ?? null, last, lastRequest: this.request }) ?? { side: 'front' };
  }

  /**
   * After a still, a skip or a guidance answer: the cap (also before the template is confirmed), the stop rule, else the
   * next request. While a guidance answer is out neither ends the capture: it may judge the still blurred.
   */
  private advance(last: Still | null = null, next: CoverageRequest | null = null): void {
    const cov = this.coverage;
    this.deps.onProgress?.(cov);
    const waiting = this.pendingGuide !== null;
    if (!waiting && cov.capped) { this.finish(cov, true); return; }
    // An appended capture (one more still) never ends before a new still is stored.
    if (!waiting && this.templateConfirmed && cov.done && this.storedThisRun > 0) { this.finish(cov, false); return; }
    this.request = next ?? this.ruleNext(last);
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
      const fields: Record<string, DiagnosticsValue> = { event: 'ai', kind, ok: true, ms, usd: reply.usd };
      if ('template' in reply.answer) fields.template = reply.answer.template as AiTemplate;
      this.deps.log?.(fields);
    } else this.deps.log?.({ event: 'ai', kind, ok: false, ms, code: aiErrorCode(error) });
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
    void Promise.all(views.map((s) => aiImage(s.index)))
      .then((images) => recognise(images, { ...this.deps.hints }, this.confirmedSize))
      .then((reply) => {
        this.logAi('recognise', started, reply);
        if (this.phaseValue !== 'recognising') return;
        this.answer = reply.answer;
        this.phaseValue = reply.answer.template === 'none' ? 'noTemplate' : 'proposal';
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
    // The rules' next request stands until the AI answers in time; the end waits for the answer (advance).
    this.advance(still);
    const cov = this.coverage;
    void aiImage!(still.index)
      .then((image) => guideAi!(image, { sidesSeen: cov.sidesSeen, partsSeen: cov.partsSeen }, this.parts, this.answer?.product ?? null))
      .then((reply) => {
        this.logAi('guide', started, reply);
        this.guideFailures = 0;
        // Its time ran out already (the rules decided then) or a later still's call is out: the answer is dropped.
        if (this.pendingGuide !== pending) return;
        this.pendingGuide = null;
        if (this.phaseValue !== 'shooting') return;
        if (this.deps.now() > pending.until) { this.advance(still); return; }
        still.ai = { blurred: reply.answer.blurred, partsSeen: reply.answer.partsSeen };
        if (reply.answer.blurred) this.blurredUntil = this.deps.now() + BLURRED_LINE_MS;
        this.advance(still, reply.answer.blurred ? request : this.aiNext(reply.answer));
      }, (error: unknown) => {
        this.logAi('guide', started, null, error);
        // The host refusing a still without a mask (NO_MASK) is no failure of the AI.
        if (aiErrorCode(error) !== 'NO_MASK') this.guideFailures += 1;
        if (aiTurnedOff(error) || this.guideFailures >= MAX_GUIDE_FAILURES) this.aiOff = true;
        if (this.pendingGuide !== pending) return;
        this.pendingGuide = null;
        // No answer: the rules decide now (and may end the capture).
        if (this.phaseValue === 'shooting') this.advance(still);
      });
  }

  /** The guidance answer's time ran out: it no longer holds the shutter or the end, and the rules decide. */
  private expireGuide(): void {
    const pending = this.pendingGuide;
    if (!pending || this.deps.now() <= pending.until) return;
    this.pendingGuide = null;
    if (this.phaseValue === 'shooting') this.advance(pending.still);
  }

  /** The AI's next request when it is one the capture still needs (a required side not seen, a named part not seen); else null (the rules'). */
  private aiNext(answer: GuideAnswer): CoverageRequest | null {
    const cov = this.coverage;
    const next = answer.next;
    if (!next) return null;
    if ('side' in next) return cov.missingSides.includes(next.side) ? { side: next.side } : null;
    return cov.missingParts.includes(next.part) ? { part: next.part } : null;
  }
}
