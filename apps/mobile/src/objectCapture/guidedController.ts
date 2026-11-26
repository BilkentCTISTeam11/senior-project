import { guide, parseSignals, promptFor, shutter, SHUTTER_START, type PromptKey, type ShutterState } from './guidance';
import { currentStep, markDone, markNotShot, notShotTargets, progressCounts, type PlanProgress } from './guidedPlan';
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
};

export class GuidedController {
  private state: ShutterState = SHUTTER_START;
  private sizeAccepted = false;
  private lastPrompt: PromptKey | null = null;
  private lastSent = '';

  constructor(private readonly plan: readonly ShotStep[], private progressValue: PlanProgress, private readonly deps: GuidedControllerDeps) {}

  get progress(): PlanProgress { return this.progressValue; }
  get shutterState(): ShutterState { return this.state; }

  /** The line for a step and prompt: what to shoot, then what to do. */
  line(step: ShotStep | null, prompt: PromptKey | 'complete'): string {
    const { t } = this.deps;
    if (!step || prompt === 'complete') return t('objectCapture.guided.prompts.complete');
    const what = step.part
      ? t('objectCapture.guided.material', { part: t(`objectCapture.guided.parts.${step.part}`), hint: this.deps.hints[step.part] ?? t('objectCapture.guided.noHint') })
      : t(`objectCapture.guided.steps.${step.target}`);
    return `${what}: ${t(`objectCapture.guided.prompts.${prompt}`)}`;
  }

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
    if (!step) { this.lastPrompt = null; this.send(this.line(null, 'complete')); return; }
    const guidance = guide(step, signals, this.sizeAccepted);
    const next = shutter(this.state, { type: 'signals', ready: guidance.ready, now: this.deps.now() });
    this.state = next.state;
    if (next.fire) this.fire(step, next.fire.auto);
    this.lastPrompt = guidance.prompt;
    this.send(this.line(step, promptFor(guidance, this.state)));
  }

  onAction(action: GuidedAction): void {
    if (action === 'productPicked') { this.sizeAccepted = false; return; }
    const step = currentStep(this.plan, this.progressValue);
    if (action === 'notShot') {
      if (!step || this.state.phase === 'capturing') return;
      this.progressValue = markNotShot(this.progressValue, step);
      this.state = SHUTTER_START;
      this.deps.onProgress(this.progressValue);
      void this.deps.setNotShot(notShotTargets(this.plan, this.progressValue)).catch(() => undefined);
      this.send(this.line(currentStep(this.plan, this.progressValue), 'hold'));
      return;
    }
    // The shutter answers the size question while it is asked (no dialog in the native host yet).
    if (this.lastPrompt === 'size_check') { this.sizeAccepted = true; return; }
    const next = shutter(this.state, { type: 'manual', now: this.deps.now() });
    this.state = next.state;
    if (next.fire) this.fire(step, false);
  }

  /** One still; a plan step is done when it is stored. Without a step (plan through) it is a `manual` view. */
  private fire(step: ShotStep | null, auto: boolean): void {
    const request = step ? { target: step.target, role: step.role, part: step.part, auto } : { target: 'manual', role: 'view' as const, part: null, auto };
    this.deps.capture(request).then(() => {
      this.state = shutter(this.state, { type: 'stored', now: this.deps.now() }).state;
      if (step) {
        this.progressValue = markDone(this.progressValue, step);
        this.deps.onProgress(this.progressValue);
      }
    }, () => {
      this.state = shutter(this.state, { type: 'failed', now: this.deps.now() }).state;
    });
  }
}
