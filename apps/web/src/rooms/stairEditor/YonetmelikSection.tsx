import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StairComplianceItem } from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { Check, Section } from './controls';

const TONE = { OK: 'text-emerald-700', FAIL: 'text-danger-700', UNKNOWN: 'text-ink-500' } as const;

/** The regulation guide: collapsed by default; "Asansör var" lives only here (the editor passes it to the compliance check). */
export function YonetmelikSection({ items, hasLift, onHasLift }: { items: readonly StairComplianceItem[]; hasLift: boolean; onHasLift: (v: boolean) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const c = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.compliance.${k}`, o);
  const fmt = (x: number | string) => (typeof x === 'number' ? t('homes.stairs.editor.cm', { value: (Math.round(x * 1000) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : x);
  return (
    <Section id="yonetmelik" legend={c('heading')}>
      <p className="text-xs text-ink-500">{c('note')}</p>
      <button type="button" aria-expanded={open} aria-controls="stair-compliance-list" data-testid="stair-compliance-toggle"
        className="inline-flex min-h-11 items-center rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600"
        onClick={() => setOpen((v) => !v)}>
        {c(open ? 'hide' : 'show')}
      </button>
      {open && (
        <div id="stair-compliance-list" className="space-y-2">
          <Check id="has-lift" label={c('hasLift')} checked={hasLift} onChange={onHasLift} />
          <ul data-testid="stair-compliance" className="space-y-2">
            {items.map((it, i) => (
              <li key={`${it.code}-${i}`} data-testid={`stair-compliance-${it.code}`} data-status={it.status} className="rounded-lg border border-ink-100 bg-white p-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{c(`codes.${it.code}`)}</span>
                  <span data-testid={`stair-compliance-status-${it.code}`} className={cn('font-medium', TONE[it.status])}>{c(`status.${it.status}`)}</span>
                </div>
                <p className="text-xs text-ink-700">
                  {it.value !== undefined && <>{c('value')}: {fmt(it.value)}{' · '}</>}
                  {c('limit')}: {fmt(it.limit)}
                </p>
                <p className="text-xs text-ink-500">{c('measuredAt')}: {it.measuredAt} · {c('ref')}: {it.ref}{it.note ? ` · ${it.note}` : ''}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
