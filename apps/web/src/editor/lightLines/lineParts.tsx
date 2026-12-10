import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { layerIssueText } from '../designZones/zoneText';
import { PRESS } from '../KitchenControls';
import type { LineNotice } from './lightLineActions';

export const cardClass = 'rounded-xl border border-ink-200 bg-white p-3';
export const dangerClass = 'h-11 w-full rounded-full border border-ink-200 text-[13px] font-medium text-danger-600';
export const primaryClass = 'h-11 w-full rounded-full bg-ink-950 text-[13px] font-semibold text-white disabled:opacity-50';
export const secondaryClass = 'h-11 w-full rounded-full border border-ink-200 text-[13px] font-medium';
export const addClass = 'mt-2 h-11 rounded-full border border-dashed border-ink-300 px-4 text-[13px] font-medium text-emerald-700 disabled:opacity-50';
export const chipClass = (on: boolean) => cn('h-11 rounded-full px-4 text-[13px] font-medium', on ? 'bg-ink-950 text-white' : 'border border-ink-200 text-ink-950', PRESS);

export function Refusal({ notice }: { notice: LineNotice | null }) {
  const { t } = useTranslation();
  if (!notice) return null;
  return (
    <p role="alert" data-testid="light-lines-notice" data-code={notice.code} className="mt-2 rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
      {notice.code === 'wallFull' ? t('editor.lightLines.gap.wallFull') : layerIssueText(t, notice.code, notice.params, notice.code)}
    </p>
  );
}

/** Why "Ekle" is disabled. */
export function CapHint({ cap }: { cap: 'capLines' | 'capSlots' | null }) {
  const { t } = useTranslation();
  if (!cap) return null;
  return (
    <p className="mt-1.5 text-xs text-ink-700" data-testid="light-lines-cap">
      {t(`editor.lightLines.${cap}`)}
    </p>
  );
}
