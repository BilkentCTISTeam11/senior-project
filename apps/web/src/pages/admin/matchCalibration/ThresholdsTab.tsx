import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiErrorMessage } from '../../../admin/components/apiErrorMessage';
import { AdminCard } from '../../../admin/components/AdminCard';
import { ConfirmModal } from '../../../admin/components/ConfirmModal';
import { ErrorState } from '../../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../../admin/components/StatusChip';
import {
  type FamilyReport, type ThresholdConfig, useApproveConfig, useCalibrationStatus, useConfigs, useProposeThresholds, useRejectConfig, useRevokeConfig, useThresholdReport,
} from '../../../admin/matchCalibration.api';
import { formatPercent, formatScore } from '../../../admin/matchCalibration.logic';
import { adminButton } from '../../../admin/styles';
import { Button } from '../../../components/ui/Button';

const TONE: Record<FamilyReport['status'], ChipTone> = { ok: 'success', insufficient: 'neutral', 'no-threshold': 'warning', unstable: 'danger', unconfirmed: 'warning' };
const dateOf = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '–');

/** M9-4 P1d spec 7-8: the per-family derivation, the proposal, and the owner's explicit "Onayla" (an approval with `autoApply` is read by the matcher, P1d-2; one without it is a record only). */
export function ThresholdsTab() {
  const { t } = useTranslation();
  const status = useCalibrationStatus();
  const report = useThresholdReport();
  const configs = useConfigs();
  const propose = useProposeThresholds();
  const approve = useApproveConfig();
  const reject = useRejectConfig();
  const revoke = useRevokeConfig();
  const [confirming, setConfirming] = useState<ThresholdConfig | null>(null);
  const r = report.data;
  if (report.isError) return <ErrorState error={report.error} onRetry={() => void report.refetch()} />;
  const proposed = status.data?.proposed ?? null;
  const approved = status.data?.approved ?? null;
  const anyOk = !!r && Object.keys(r.tAuto).length > 0;
  const mixed = (r?.scoring.embedders.length ?? 0) > 1;
  const proposeError = apiErrorMessage(t, propose.error);

  return (
    <div className="space-y-4">
      <AdminCard title={t('admin.matchCal.thresholds.title')} subtitle={t('admin.matchCal.thresholds.intro', { min: r?.minN ?? 5 })}>
        {r && <p className="mb-3 text-[13px] text-ink-500">{t('admin.matchCal.thresholds.version', { version: r.matcherVersion })}</p>}
        {r && r.photoRows === 0 && <p role="status" className="mb-3 rounded-xl bg-ink-100 px-4 py-3 text-sm text-ink-700">{t('admin.matchCal.thresholds.insufficient')}</p>}
        {r && r.families.length > 0 && (
          <div className="overflow-x-auto" role="region" aria-label={t('admin.matchCal.thresholds.familyTable')} tabIndex={0}>
            <table className="w-full min-w-[860px] text-left text-[13px]">
              <caption className="sr-only">{t('admin.matchCal.thresholds.familyTable')}</caption>
              <thead>
                <tr className="border-b border-ink-200 text-ink-500">
                  {(['family', 'n', 'same', 'similar', 'different', 'skipped', 't', 'precision', 'sameOnly', 'coverage', 'cp', 'loo', 'status'] as const).map((c) => (
                    <th key={c} scope="col" className="px-2 py-2 font-semibold">{t(`admin.matchCal.thresholds.cols.${c}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.families.map((f) => (
                  <tr key={f.family} className="border-b border-ink-100">
                    <th scope="row" className="px-2 py-2 font-semibold text-ink-950">{f.family}</th>
                    <td className="px-2 py-2">{f.n}</td><td className="px-2 py-2">{f.same}</td><td className="px-2 py-2">{f.similar}</td><td className="px-2 py-2">{f.different}</td><td className="px-2 py-2">{f.skipped}</td>
                    <td className="px-2 py-2 font-semibold">{f.tAuto === null ? '–' : formatScore(f.tAuto)}</td>
                    <td className="px-2 py-2">{formatPercent(f.precisionAtT)}</td><td className="px-2 py-2">{formatPercent(f.precisionSameOnlyAtT)}</td><td className="px-2 py-2">{formatPercent(f.coverage)}</td>
                    <td className="px-2 py-2">{formatPercent(f.cpLower)}</td>
                    <td className="px-2 py-2">{f.looN ? `${f.looN} · ${formatPercent(f.looPrecision)}` : '–'}</td>
                    <td className="px-2 py-2"><StatusChip tone={TONE[f.status]}>{t(`admin.matchCal.thresholds.status.${f.status}`)}</StatusChip></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r && r.overall.n > 0 && (
          <p className="mt-3 text-[13px] text-ink-700">{t('admin.matchCal.thresholds.overall', { auto: r.overall.autoN, n: r.overall.n, precision: formatPercent(r.overall.precision) })}</p>
        )}
        {r && <p className="mt-1 text-[12px] text-ink-500">{t('admin.matchCal.thresholds.excluded', { size: r.excluded.sizeBasis, approx: r.excluded.approximate, matchOnly: r.excluded.matchOnly, notFits: r.excluded.notFits, lower: r.excluded.lowerRanks })}</p>}
        {mixed && r && <p role="alert" className="mt-3 text-sm text-danger-600">{t('admin.matchCal.thresholds.mixed', { embedders: r.scoring.embedders.join(', ') })}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button className={adminButton.primary} disabled={!anyOk || mixed} loading={propose.isPending} onClick={() => propose.mutate(r!.matcherVersion)}>
            {propose.isPending ? t('admin.matchCal.thresholds.proposing') : t('admin.matchCal.thresholds.propose')}
          </Button>
          {r && !anyOk && <span className="text-[13px] text-ink-500">{t('admin.matchCal.thresholds.nothing')}</span>}
        </div>
        {proposeError && <p role="alert" className="mt-2 text-sm text-danger-600">{proposeError}</p>}
      </AdminCard>

      <AdminCard title={t('admin.matchCal.thresholds.proposed.title')} subtitle={t('admin.matchCal.thresholds.proposed.hint')}>
        {proposed ? (
          <div className="space-y-3">
            <ConfigRows config={proposed} />
            <div className="flex flex-wrap gap-2.5">
              <Button className={adminButton.primary} onClick={() => setConfirming(proposed)}>{t('admin.matchCal.thresholds.proposed.approve')}</Button>
              <Button variant="secondary" className={adminButton.secondary} loading={reject.isPending} onClick={() => reject.mutate(proposed.id)}>{t('admin.matchCal.thresholds.proposed.reject')}</Button>
            </div>
            {reject.error ? <p role="alert" className="text-sm text-danger-600">{apiErrorMessage(t, reject.error)}</p> : null}
          </div>
        ) : <p className="text-sm text-ink-500">–</p>}
      </AdminCard>

      <AdminCard title={t('admin.matchCal.thresholds.approved.title')}>
        {approved ? (
          <div className="space-y-2">
            <p className="text-[13px] text-ink-700">{t(approved.params.autoApply ? 'admin.matchCal.thresholds.approved.hint' : 'admin.matchCal.thresholds.approved.record', { date: dateOf(approved.decidedAt) })}</p>
            <ConfigRows config={approved} />
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" className={adminButton.secondary} loading={revoke.isPending} onClick={() => revoke.mutate(approved.id)}>{t('admin.matchCal.thresholds.approved.revoke')}</Button>
              <span className="text-[12px] text-ink-500">{t('admin.matchCal.thresholds.approved.revokeHint')}</span>
            </div>
            {revoke.error ? <p role="alert" className="text-sm text-danger-600">{apiErrorMessage(t, revoke.error)}</p> : null}
          </div>
        ) : <p className="text-sm text-ink-500">{t('admin.matchCal.thresholds.approved.none')}</p>}
      </AdminCard>

      {configs.data && configs.data.length > 0 && (
        <AdminCard title={t('admin.matchCal.thresholds.history')}>
          <ul className="space-y-1.5 text-[13px] text-ink-700">
            {configs.data.map((c) => (
              <li key={c.id} className="flex flex-wrap gap-2">
                <StatusChip tone={c.status === 'APPROVED' ? 'success' : c.status === 'PROPOSED' ? 'info' : 'neutral'}>{t(`admin.matchCal.thresholds.statusNames.${c.status}`)}</StatusChip>
                <span>{dateOf(c.createdAt)}</span>
                <span>{Object.entries(c.params.tAuto).map(([f, v]) => `${f} ${formatScore(v)}`).join(' · ')}</span>
              </li>
            ))}
          </ul>
        </AdminCard>
      )}

      {confirming && (
        <ConfirmModal
          title={t('admin.matchCal.thresholds.confirm.title')}
          description={t('admin.matchCal.thresholds.confirm.description')}
          confirmLabel={t('admin.matchCal.thresholds.confirm.confirm')}
          pending={approve.isPending}
          error={approve.error}
          onClose={() => { approve.reset(); setConfirming(null); }}
          onConfirm={() => approve.mutate({ id: confirming.id, digest: confirming.digest }, { onSuccess: () => setConfirming(null) })}
        >
          <ul className="space-y-1 text-[13px] text-ink-950">
            {confirming.evidence.families.filter((f) => f.tAuto !== null).map((f) => (
              <li key={f.family}>{t('admin.matchCal.thresholds.confirm.row', { family: f.family, n: f.nAtT, cp: formatPercent(f.cpLower), t: formatScore(f.tAuto), precision: formatPercent(f.precisionAtT), coverage: formatPercent(f.coverage) })}</li>
            ))}
          </ul>
          <p className="text-[13px] font-semibold text-ink-950">{t('admin.matchCal.thresholds.confirm.note')}</p>
        </ConfirmModal>
      )}
    </div>
  );
}

function ConfigRows({ config }: { config: ThresholdConfig }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1 text-[13px] text-ink-950">
      {config.evidence.families.filter((f) => config.params.tAuto[f.family] !== undefined).map((f) => (
        <li key={f.family}>{t('admin.matchCal.thresholds.confirm.row', { family: f.family, n: f.nAtT, cp: formatPercent(f.cpLower), t: formatScore(config.params.tAuto[f.family]), precision: formatPercent(f.precisionAtT), coverage: formatPercent(f.coverage) })}</li>
      ))}
    </ul>
  );
}
