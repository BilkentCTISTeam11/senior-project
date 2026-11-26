/**
 * CV3-09m (09m1) — the creation flow's step indicator: 1 Duvar · 2 Tür ve ölçü · 3 İç düzen · 4 Görünüm. The current step is bold
 * (`aria-current="step"`), the steps already done are buttons that go back (44 px), the ones ahead are plain text (the flow's own
 * Devam moves forward: a step is never entered before the one before it has been seen).
 */
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { PRESS } from './KitchenControls';
import { STORAGE_STEPS, type StorageStep } from './storage.store';

const STEP_KEY: Record<StorageStep, 'wall' | 'type' | 'interior' | 'look'> = { 1: 'wall', 2: 'type', 3: 'interior', 4: 'look' };

export function StorageStepper({ step, onStep }: { step: StorageStep; onStep: (step: StorageStep) => void }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('editor.storage.flow.stepsLabel')} data-testid="storage-stepper" className="mb-3">
      <ol className="flex items-center gap-1">
        {STORAGE_STEPS.map((n) => {
          const name = t(`editor.storage.flow.step.${STEP_KEY[n]}`);
          const done = n < step;
          const current = n === step;
          const badge = (
            <span
              aria-hidden
              className={cn(
                'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                current ? 'bg-ink-950 text-ink-50' : done ? 'bg-emerald-600 text-white' : 'bg-ink-200 text-ink-700',
              )}
            >
              {n}
            </span>
          );
          const label = <span className={cn('line-clamp-2 min-w-0 break-words text-[12px] leading-tight', current ? 'font-bold text-ink-950' : done ? 'font-medium text-ink-950' : 'text-ink-700')}>{name}</span>;
          return (
            <li key={n} className="flex min-w-0 flex-1 basis-0 items-center" data-testid={`storage-step-${n}`}>
              {done ? (
                <button
                  type="button"
                  aria-label={t('editor.storage.flow.stepBack', { name })}
                  onClick={() => onStep(n)}
                  className={cn('flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 text-left', PRESS)}
                >
                  {badge}
                  {label}
                </button>
              ) : (
                <span aria-current={current ? 'step' : undefined} className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-1">
                  {badge}
                  {label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
