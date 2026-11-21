import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { ErrorState } from '../../../admin/components/StateViews';
import { useTuning } from '../../../admin/matchCalibration.api';
import { formatPercent } from '../../../admin/matchCalibration.logic';

const cell = 'px-2 py-1.5';
const head = 'px-2 py-1.5 font-semibold text-ink-500';
const num = (v: number | null) => (v === null ? '–' : String(v));

/** M9-4 P1d spec 9: read-only statistics for the R1 margin and weights, APPROX_MIN_SIZE and the score bands. Nothing on this tab writes anything. */
export function TuningTab() {
  const { t } = useTranslation();
  const q = useTuning();
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d) return <p role="status" className="p-6 text-sm text-ink-500">…</p>;
  const none = <p className="text-sm text-ink-500">{t('admin.matchCal.tuning.none')}</p>;
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-700">{t('admin.matchCal.tuning.intro')}</p>
      <AdminCard title={t('admin.matchCal.tuning.biasTitle')}>
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-ink-700">
          <li>{t('admin.matchCal.tuning.bias1')}</li>
          <li>{t('admin.matchCal.tuning.bias2')}</li>
          <li>{t('admin.matchCal.tuning.bias3')}</li>
        </ul>
      </AdminCard>

      <AdminCard title={t('admin.matchCal.tuning.r1')} subtitle={t('admin.matchCal.tuning.r1Info', { answered: d.r1.answered, decided: d.r1.decidedWithoutCard, margin: d.reference.r1DecideMargin })}>
        {d.r1.answered === 0 ? none : (
          <div className="grid gap-4 lg:grid-cols-2">
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{t('admin.matchCal.tuning.r1')}</caption>
              <thead><tr className="border-b border-ink-200">{(['margin', 'decided', 'correct', 'wrong', 'asked'] as const).map((c) => <th key={c} scope="col" className={head}>{t(`admin.matchCal.tuning.${c}`)}</th>)}</tr></thead>
              <tbody>{d.r1.sweep.map((s) => <tr key={s.margin} className="border-b border-ink-100"><th scope="row" className={cell}>{s.margin}</th><td className={cell}>{s.decided}</td><td className={cell}>{s.correct}</td><td className={cell}>{s.wrong}</td><td className={cell}>{s.stillAsked}</td></tr>)}</tbody>
            </table>
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{t('admin.matchCal.tuning.term')}</caption>
              <thead><tr className="border-b border-ink-200"><th scope="col" className={head}>{t('admin.matchCal.tuning.term')}</th><th scope="col" className={head}>{t('admin.matchCal.tuning.hood')}</th><th scope="col" className={head}>{t('admin.matchCal.tuning.ac')}</th></tr></thead>
              <tbody>{d.r1.terms.map((x) => <tr key={x.term} className="border-b border-ink-100"><th scope="row" className={cell}>{x.term}</th><td className={cell}>{x.hoodN} · {num(x.hoodMean)}</td><td className={cell}>{x.acN} · {num(x.acMean)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </AdminCard>

      <AdminCard title={t('admin.matchCal.tuning.approx')}>
        {d.approxBands.every((b) => b.n === 0) ? none : (
          <table className="w-full max-w-xl text-left text-[13px]">
            <caption className="sr-only">{t('admin.matchCal.tuning.approx')}</caption>
            <thead><tr className="border-b border-ink-200">{(['approxBand', 'approxN', 'approxPositive', 'approxDifferent'] as const).map((c) => <th key={c} scope="col" className={head}>{t(`admin.matchCal.tuning.${c}`)}</th>)}</tr></thead>
            <tbody>{d.approxBands.map((b) => <tr key={b.from} className="border-b border-ink-100"><th scope="row" className={cell}>{b.from.toFixed(2)}–{b.to.toFixed(2)}</th><td className={cell}>{b.n}</td><td className={cell}>{b.positive}</td><td className={cell}>{b.different}</td></tr>)}</tbody>
          </table>
        )}
      </AdminCard>

      <AdminCard title={t('admin.matchCal.tuning.ranking')}>
        {d.ranking.families.length === 0 ? none : (
          <div className="grid gap-4 lg:grid-cols-2">
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{t('admin.matchCal.tuning.ranking')}</caption>
              <thead><tr className="border-b border-ink-200">{(['rankFamily', 'objects', 'top1', 'best3', 'firstRank'] as const).map((c) => <th key={c} scope="col" className={head}>{t(`admin.matchCal.tuning.${c}`)}</th>)}</tr></thead>
              <tbody>{d.ranking.families.map((f) => <tr key={f.family} className="border-b border-ink-100"><th scope="row" className={cell}>{f.family}</th><td className={cell}>{f.objects}</td><td className={cell}>{formatPercent(f.top1Positive)}</td><td className={cell}>{formatPercent(f.bestOf3Positive)}</td><td className={cell}>{num(f.meanFirstPositiveRank)}</td></tr>)}</tbody>
            </table>
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{t('admin.matchCal.tuning.bands')}</caption>
              <thead><tr className="border-b border-ink-200">{(['basis', 'band', 'objects', 'precision'] as const).map((c) => <th key={c} scope="col" className={head}>{t(`admin.matchCal.tuning.${c}`)}</th>)}</tr></thead>
              <tbody>{d.ranking.bands.filter((b) => b.n > 0).map((b) => <tr key={`${b.basis}${b.from}`} className="border-b border-ink-100"><th scope="row" className={cell}>{b.basis}</th><td className={cell}>{b.from.toFixed(2)}–{b.to.toFixed(2)}</td><td className={cell}>{b.n}</td><td className={cell}>{formatPercent(b.precision)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </AdminCard>
    </div>
  );
}
