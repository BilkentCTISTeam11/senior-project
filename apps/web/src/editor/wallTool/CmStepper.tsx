import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { PRESS } from '../KitchenControls';

/** A 44 px stepper row in centimetres (or a plain count), shared by the wall tool and the light lines section. */
export function CmStepper({
  label,
  value,
  onStep,
  testId,
  step = 5,
  count = false,
}: {
  label: string;
  value: number;
  onStep: (delta: number) => void;
  testId: string;
  step?: number;
  /** A plain count (shelves), not centimetres. */
  count?: boolean;
}) {
  const { t } = useTranslation();
  const less = count ? t('editor.wallTool.less', { label }) : t('editor.wallTool.minus', { label, cm: step });
  const more = count ? t('editor.wallTool.more', { label }) : t('editor.wallTool.plus', { label, cm: step });
  return (
    <div className="flex items-center justify-between gap-2" role="group" aria-label={label} data-testid={testId}>
      <span className="min-w-0 flex-1 text-[13px] text-ink-700">{label}</span>
      <button type="button" aria-label={less} onClick={() => onStep(-step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>{count ? '−' : `−${step}`}</span>
      </button>
      <span className="w-16 text-center text-sm font-semibold tabular-nums text-ink-950" aria-live="polite" data-testid={`${testId}-value`}>
        {count ? value : t('editor.wallTool.cm', { cm: value })}
      </span>
      <button type="button" aria-label={more} onClick={() => onStep(step)} className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)}>
        <span aria-hidden>{count ? '+' : `+${step}`}</span>
      </button>
    </div>
  );
}
