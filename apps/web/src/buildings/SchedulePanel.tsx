import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { toErrorText } from '../lib/errorText';
import { downloadScheduleCsv, type Schedule } from './buildings.api';
import { summaryText } from './UnitWarnings';

const m2 = (n: number, lng: string) => new Intl.NumberFormat(lng, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

/** The unit schedule (P3-8a §6): rows, totals per level, the unmapped bucket and the area wording; the CSV comes from the API. */
export function SchedulePanel({ buildingId, schedule }: { buildingId: string; schedule: Schedule }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.resolvedLanguage ?? 'tr';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const { totals } = schedule;
  const download = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await downloadScheduleCsv(buildingId);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-3 p-4" aria-labelledby="schedule-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionLabel id="schedule-title">{t('buildings.schedule.title')}</SectionLabel>
        <Button size="sm" variant="secondary" onClick={() => void download()} loading={busy}>
          <Download className="size-4" aria-hidden />
          {t('buildings.schedule.csv')}
        </Button>
      </div>
      {error != null && <Alert tone="danger">{toErrorText(t, error, 'buildings')}</Alert>}
      <p className="text-xs text-ink-500">{t('buildings.schedule.areaLabel')}. {schedule.areaBasisNote}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" data-testid="schedule-table">
          <caption className="sr-only">{t('buildings.schedule.title')}</caption>
          <thead className="text-xs text-ink-500">
            <tr>
              <th scope="col" className="py-1 pr-3">{t('buildings.units.unitNo')}</th>
              <th scope="col" className="py-1 pr-3">{t('buildings.units.name')}</th>
              <th scope="col" className="py-1 pr-3">{t('buildings.units.levels')}</th>
              <th scope="col" className="py-1 pr-3">{t('buildings.units.kind')}</th>
              <th scope="col" className="py-1 pr-3 text-right">{t('buildings.schedule.net')}</th>
              <th scope="col" className="py-1 pr-3 text-right">{t('buildings.schedule.open')}</th>
              <th scope="col" className="py-1">{t('buildings.schedule.notes')}</th>
            </tr>
          </thead>
          <tbody>
            {schedule.rows.map((r) => (
              <tr key={r.homeId} className="border-t border-ink-200 align-top" data-testid={`schedule-row-${r.homeId}`}>
                <td className="py-1.5 pr-3">{r.unitNo ?? '—'}</td>
                <td className="py-1.5 pr-3">{r.removed ? t('buildings.units.removedName') : r.name}</td>
                <td className="py-1.5 pr-3">{r.levelNames.join(', ') || '—'}</td>
                <td className="py-1.5 pr-3">{r.roomSummary ? `${r.kindLabel} ${summaryText(t, r.roomSummary)}` : r.kindLabel}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(r.netArea, lng)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(r.openArea, lng)}</td>
                <td className="py-1.5 text-xs text-ink-500">{r.notes.join(' · ')}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {totals.perLevel.map((l) => (
              <tr key={l.levelId} className="border-t border-ink-200 text-ink-700" data-testid={`schedule-level-${l.levelId}`}>
                <th scope="row" colSpan={4} className="py-1.5 pr-3 text-left font-medium">{t('buildings.schedule.levelTotal', { name: l.name })}</th>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(l.netArea, lng)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(l.openArea, lng)}</td>
                <td />
              </tr>
            ))}
            {(totals.unmapped.netArea > 0 || totals.unmapped.openArea > 0) && (
              <tr className="border-t border-ink-200 text-ink-700" data-testid="schedule-unmapped">
                <th scope="row" colSpan={4} className="py-1.5 pr-3 text-left font-medium">{t('buildings.schedule.unmapped')}</th>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(totals.unmapped.netArea, lng)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{m2(totals.unmapped.openArea, lng)}</td>
                <td />
              </tr>
            )}
            <tr className="border-t-2 border-ink-300 font-semibold" data-testid="schedule-total">
              <th scope="row" colSpan={4} className="py-1.5 pr-3 text-left">{t('buildings.schedule.total', { count: totals.unitCount })}</th>
              <td className="py-1.5 pr-3 text-right tabular-nums">{m2(totals.netArea, lng)}</td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{m2(totals.openArea, lng)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-ink-500">{totals.note}</p>
      <p className="text-xs text-ink-500">{schedule.toleranceNote}</p>
      <p className="text-xs text-ink-500">{schedule.notice}</p>
    </Card>
  );
}
