import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { AdminPage } from '../../admin/components/AdminPage';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { CALIBRATION_ENABLED, downloadExport, useCalibrationStatus } from '../../admin/matchCalibration.api';
import { adminButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { LabelTab } from './matchCalibration/LabelTab';
import { ThresholdsTab } from './matchCalibration/ThresholdsTab';
import { TuningTab } from './matchCalibration/TuningTab';

type Tab = 'label' | 'thresholds' | 'tuning';
const TABS: Tab[] = ['label', 'thresholds', 'tuning'];

/**
 * M9-4 P1d: the owner's calibration page (docs/tasks/mobile/M9-4-P1d-calibration-spec.md). Behind `VITE_ROOM_MATCH_CALIBRATION` and the API's allowlists:
 * any 404 from the API renders the "off" state. An approval with `autoApply` (the "Onayla ve AUTO'yu aç" confirmation) is read by the matcher from its next run, for the owner's own test accounts only (P1d-2); an older approval without it is a record only.
 */
export function AdminMatchCalibrationPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('label');
  const [exportError, setExportError] = useState(false);
  const status = useCalibrationStatus();
  const off = !CALIBRATION_ENABLED || (status.isError && isApiError(status.error) && status.error.statusCode === 404);
  const title = t('admin.matchCal.title');

  if (off) {
    return (
      <AdminPage title={title}>
        <EmptyState title={t('admin.matchCal.disabled.title')} hint={t('admin.matchCal.disabled.hint')} />
      </AdminPage>
    );
  }
  if (status.isError) return <AdminPage title={title}><ErrorState error={status.error} onRetry={() => void status.refetch()} /></AdminPage>;

  const exportAs = (format: 'csv' | 'json') => {
    setExportError(false);
    downloadExport(format, status.data?.matcherVersion).catch(() => setExportError(true));
  };
  return (
    <AdminPage
      title={title}
      description={t('admin.matchCal.subtitle')}
      actions={
        <>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => exportAs('csv')}>{t('admin.matchCal.export.csv')}</Button>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => exportAs('json')}>{t('admin.matchCal.export.json')}</Button>
        </>
      }
    >
      {exportError && <p role="alert" className="text-sm text-danger-600">{t('admin.matchCal.export.failed')}</p>}
      <div role="tablist" aria-label={t('admin.matchCal.tabs.aria')} className="flex flex-wrap gap-2">
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            type="button"
            id={`match-cal-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`match-cal-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              const i = TABS.indexOf(id);
              const next = e.key === 'ArrowRight' ? TABS[(i + 1) % TABS.length] : e.key === 'ArrowLeft' ? TABS[(i + TABS.length - 1) % TABS.length] : null;
              if (next) { e.preventDefault(); setTab(next); document.getElementById(`match-cal-tab-${next}`)?.focus(); }
            }}
            className={cn('min-h-11 rounded-[10px] border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-copper-500', tab === id ? 'border-copper-500 bg-copper-500 text-white' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100')}
          >
            {t(`admin.matchCal.tabs.${id}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`match-cal-panel-${tab}`} aria-labelledby={`match-cal-tab-${tab}`}>
        {tab === 'label' && <LabelTab />}
        {tab === 'thresholds' && <ThresholdsTab />}
        {tab === 'tuning' && <TuningTab />}
      </div>
    </AdminPage>
  );
}
