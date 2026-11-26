import { guide, parseSignals, promptFor, shutter, SHUTTER_START, type PromptKey, type ShutterState } from './guidance';
import { currentStep, markDone, markNotShot, notShotTargets, progressCounts, type PlanProgress } from './guidedPlan';
import type { ProductCaptureSize } from './depthCapture';
import type { GuidedAction } from './guidedCapture';
import type { ShotStep } from './shotPlan';

/**
 * OC-12 S4R-5: the JS side of a live guided capture. It takes the native signals and button actions, runs the rule
 * engine and the auto-shutter, keeps the plan's progress and answers with the line, the not-shot targets and still
 * requests. Its effects are injected, so it is tested without the native host.
 */
export type GuidedControllerDeps = {
  /** Translated text (i18next's `t`). */
  t(key: string, options?: Record<string, unknown>): string;
  setLine(line: string, progress: string, notShotEnabled: boolean): void;
  setNotShot(targets: string[]): Promise<void>;
  capture(request: { target: string; role: 'view' | 'closeup'; part: string | null; auto: boolean }): Promise<unknown>;
  onProgress(progress: PlanProgress): void;
  now(): number;
  /** The vendor's hint per material part (for the close-up line). */
  hints: Readonly<Record<string, string>>;
  /** The typed size (metres), for the size question's numbers (§19); null or absent when none was typed. */
  declared?: ProductCaptureSize | null;
  /**
   * OC-12 §19, the test build's diagnostics: one line per change of the prompt key or the shutter phase
   * (`{event: 'prompt', prompt, shutter, step}`) and per failed still (`{event: 'stillFailed', code, step}`). Keys and
   * plan ids only: never the line or the vendor's hint.
   */
  log?(fields: Record<string, string>): void;
};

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

/** OC-12 §19: a failed still's line (with its code) stays this long before the guidance speaks again (ms). */
export const STILL_FAILED_LINE_MS = 4000;

export class GuidedController {
  private state: ShutterState = SHUTTER_START;
  /**
   * OC-12 §19: the last failed still. Its line stays for STILL_FAILED_LINE_MS; the auto-shutter stays off until the
   * vendor presses the shutter or the step changes, so a failing still is never retried in a loop.
   */
  private failure: { code: string; until: number } | null = null;
  private autoDisarmed = false;
  private lastLogged = '';
  private sizeAccepted = false;
  private lastPrompt: PromptKey | null = null;
  private lastSent = '';

  constructor(private readonly plan: readonly ShotStep[], private progressValue: PlanProgress, private readonly deps: GuidedControllerDeps) {}

  get progress(): PlanProgress { return this.progressValue; }
  get shutterState(): ShutterState { return this.state; }

  /** The line for a step and prompt: what to shoot, then what to do. */
  line(step: ShotStep | null, prompt: PromptKey | 'complete' | 'still_failed' | 'press_shutter', code = ''): string {
    const { t } = this.deps;
    if (!step && prompt === 'still_failed') return t('objectCapture.guided.prompts.still_failed', { code });
    if (!step || prompt === 'complete') return t('objectCapture.guided.prompts.complete');
    return `${this.what(step)}: ${t(`objectCapture.guided.prompts.${prompt}`, { code })}`;
  }

  /** What the step shoots: the target, or the material close-up with the vendor's hint. */
  private what(step: ShotStep): string {
    const { t } = this.deps;
    return step.part
      ? t('objectCapture.guided.material', { part: t(`objectCapture.guided.parts.${step.part}`), hint: this.deps.hints[step.part] ?? t('objectCapture.guided.noHint') })
      : t(`objectCapture.guided.steps.${step.target}`);
  }

  /** The diagnostics line for the key shown (only on a change of the key, the shutter phase or the step). */
  private logPrompt(step: ShotStep | null, prompt: string): void {
    const key = `${prompt}|${this.state.phase}|${step?.id ?? ''}`;
    if (key === this.lastLogged) return;
    this.lastLogged = key;
    this.deps.log?.({ event: 'prompt', prompt, shutter: this.state.phase, ...(step ? { step: step.id } : {}) });
  }

  /** A new step (stored or not shot): the auto-shutter is armed again. */
  private stepChanged(): void { this.autoDisarmed = false; this.failure = null; }

  private send(line: string): void {
    const counts = progressCounts(this.plan, this.progressValue);
    const progress = this.deps.t('objectCapture.guided.progress', { done: counts.done, total: counts.total, notShot: counts.notShot });
    const step = currentStep(this.plan, this.progressValue);
    const key = `${line}|${progress}|${step !== null}`;
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.deps.setLine(line, progress, step !== null);
  }

  onSignals(body: unknown): void {
    const signals = parseSignals(body);
    if (!signals) return;
    const step = currentStep(this.plan, this.progressValue);
    if (!step) { this.lastPrompt = null; this.logPrompt(null, 'complete'); this.send(this.line(null, 'complete')); return; }
    const guidance = guide(step, signals, this.sizeAccepted);
    const now = this.deps.now();
    // With the auto-shutter off after a failed still, every gate passing never starts the hold.
    const next = shutter(this.state, { type: 'signals', ready: guidance.ready && !this.autoDisarmed, now });
    this.state = next.state;
    if (next.fire) this.fire(step, next.fire.auto);
    this.lastPrompt = guidance.prompt;
    if (this.failure && now < this.failure.until && this.state.phase !== 'capturing') {
      this.logPrompt(step, 'still_failed');
      this.send(this.line(step, 'still_failed', this.failure.code));
      return;
    }
    const prompt = promptFor(guidance, this.state);
    const shown = this.autoDisarmed && prompt === 'hold' && guidance.ready ? 'press_shutter' : prompt;
    this.logPrompt(step, shown);
    if (prompt === 'size_check' && signals.box && this.deps.declared) {
      // §19: the question shows both sizes and the difference, so the vendor can tell a wrong box from a wrong size.
      this.send(`${this.what(step)}: ${this.deps.t('objectCapture.guided.prompts.size_check_numbers', sizeCheckNumbers(signals.box.size, this.deps.declared))}`);
      return;
    }
    this.send(this.line(step, shown));
  }

  onAction(action: GuidedAction): void {
    if (action === 'productPicked') { this.sizeAccepted = false; return; }
    const step = currentStep(this.plan, this.progressValue);
    if (action === 'notShot') {
      if (!step || this.state.phase === 'capturing') return;
      this.progressValue = markNotShot(this.progressValue, step);
      this.state = SHUTTER_START;
      this.stepChanged();
      this.deps.onProgress(this.progressValue);
      void this.deps.setNotShot(notShotTargets(this.plan, this.progressValue)).catch(() => undefined);
      this.send(this.line(currentStep(this.plan, this.progressValue), 'hold'));
      return;
    }
    // The shutter answers the size question while it is asked (no dialog in the native host yet).
    if (this.lastPrompt === 'size_check') { this.sizeAccepted = true; return; }
    const next = shutter(this.state, { type: 'manual', now: this.deps.now() });
    this.state = next.state;
    if (next.fire) {
      // The vendor's own press answers the failed still: its line goes and the auto-shutter is armed again.
      this.failure = null;
      this.autoDisarmed = false;
      this.fire(step, false);
    }
  }

  /** One still; a plan step is done when it is stored. Without a step (plan through) it is a `manual` view. */
  private fire(step: ShotStep | null, auto: boolean): void {
    const request = step ? { target: step.target, role: step.role, part: step.part, auto } : { target: 'manual', role: 'view' as const, part: null, auto };
    this.deps.capture(request).then(() => {
      this.state = shutter(this.state, { type: 'stored', now: this.deps.now() }).state;
      this.stepChanged();
      if (step) {
        this.progressValue = markDone(this.progressValue, step);
        this.deps.onProgress(this.progressValue);
      }
    }, (error: unknown) => {
      // OC-12 §19: the capture goes on; the line shows the reason's code and the auto-shutter waits for the vendor.
      const now = this.deps.now();
      this.state = shutter(this.state, { type: 'failed', now }).state;
      const code = guidedErrorCode(error, 'CAPTURE_FAILED');
      this.failure = { code, until: now + STILL_FAILED_LINE_MS };
      this.autoDisarmed = true;
      const current = currentStep(this.plan, this.progressValue);
      this.deps.log?.({ event: 'stillFailed', code, ...(current ? { step: current.id } : {}) });
      this.send(this.line(current, 'still_failed', code));
    });
  }
}
