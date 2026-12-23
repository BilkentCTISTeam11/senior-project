import { useState } from 'react';
import { quotaUsage, isPlanCatalogue, groupPlans, planCreditCost, planJobs, planModes } from '@keyif/api-client';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useMe, usePlanCatalogue, useSwitchPlan } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { planName } from '../lib/localNames';

export function PlansPage() {
  const { t, i18n } = useTranslation();
  const principal = usePrincipal();
  const plans = usePlanCatalogue();
  const me = useMe();
  const switchPlan = useSwitchPlan();
  const navigate = useNavigate();
  const location = useLocation();
  const [period, setPeriod] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const usage = quotaUsage(location.state);
  const hitLimit = (location.state as { reason?: string } | null)?.reason === 'quota' ||
    new URLSearchParams(location.search).get('reason') === 'quota';
  // GENEL-02: opened from a full-quota message; that page is one step back in the history.
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;
  const title = t(hitLimit ? 'plans.limitTitle' : 'plans.title');
  const currentCode = me.data?.entitlements.plan.code;
  const money = (amount: number, currency: string) => amount.toLocaleString(i18n.language, { style: 'currency', currency });
  const number = (value: number | null) => value === null ? t('plans.unlimited') : value.toLocaleString(i18n.language);
  const catalogue = isPlanCatalogue(plans.data) ? plans.data : undefined;
  const cards = groupPlans(catalogue?.plans ?? []);

  return (
    <div className="mx-auto max-w-[1120px] md:pt-10">
      {returnTo ? <PageHeader title={title} back={returnTo} backLabel={t('common.back')} /> : <h1 className="text-xl font-semibold tracking-tight">{title}</h1>}
      {usage && <p role="status">{t('plans.limitUsage', usage)}</p>}
      <p className="mt-1 text-sm text-ink-500">{t('plans.noPayment')}</p>
      {switchPlan.isSuccess && <Alert tone="success" className="mt-4">{t('plans.switched')}</Alert>}
      {switchPlan.isError && <Alert tone="danger" className="mt-4">{t('common.error')}</Alert>}
      {plans.isPending && <p className="mt-5 text-ink-500">{t('common.loading')}</p>}
      {(plans.isError || (!plans.isPending && !catalogue)) && <Button className="mt-4" variant="secondary" onClick={() => { void plans.refetch(); }}>{t('common.retry')}</Button>}
      {cards.length > 0 && (
        <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label={t('plans.billingPeriod')}>
          {(['MONTHLY', 'ANNUAL'] as const).map((value) => (
            <Button key={value} variant={period === value ? 'primary' : 'secondary'} aria-pressed={period === value} onClick={() => setPeriod(value)}>
              {t(`plans.period.${value}`)}
            </Button>
          ))}
        </div>
      )}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(({ key, tier, periods }) => {
          const plan = periods[period] ?? periods.NONE ?? periods.MONTHLY ?? periods.ANNUAL;
          if (!plan) return null;
          const current = Object.values(periods).find((row) => row.code === currentCode);
          const isFree = plan.code === 'user_free' && plan.isDefault && plan.price === 0 && !plan.priceUsdCents;
          const canDowngrade = me.data?.role === 'END_USER' && currentCode && !current;
          return (
            <section key={key} className="flex flex-col rounded-xl border border-ink-200 bg-ink-50 p-4">
              <h2 className="text-base font-semibold">{tier ? t(`plans.tiers.${tier}`) : planName(t, plan)}</h2>
              {isFree ? <p className="mt-2 font-semibold">{money(0, plan.currency)}</p> : (
                <ul className="mt-2 space-y-1 text-sm">
                  {Object.values(periods).map((row) => (
                    <li key={row.code}>
                      <span className="font-semibold">{money(row.price, row.currency)}</span>
                      {row.priceUsdCents != null && <> · {money(row.priceUsdCents / 100, 'USD')}</>}
                      {row.period !== 'NONE' && <> {t(row.period === 'MONTHLY' ? 'plans.perMonth' : 'plans.perYear')}</>}
                    </li>
                  ))}
                </ul>
              )}
              {current && <p className="mt-2 text-xs font-semibold text-ink-600">{t('plans.current')}{current.period !== 'NONE' && <> · {t(`plans.period.${current.period}`)}</>}</p>}
              {plan.period !== 'NONE' && plan.period !== period && (
                <p className="mt-2 text-xs text-ink-600">{t('plans.limitsForPeriod', { period: t(`plans.period.${plan.period}`) })}</p>
              )}
              <ul className="mt-3 flex-1 space-y-1 text-sm text-ink-700">
                <li>{t('plans.f.credits', { n: number(plan.monthlyCredits) })}</li>
                <li>{t('plans.f.rooms', { n: number(plan.roomQuota) })}</li>
                <li>{t('plans.f.placements', { n: number(plan.placementQuota) })}</li>
                <li>{t('plans.f.totalPlacements', { n: number(plan.placementTotalQuota) })}</li>
                <li>{t('plans.f.modes', { modes: plan.modes.map((mode) => t(`plans.mode.${mode}`)).join(', ') })}</li>
                {plan.captureEnabled && <li>{t('plans.f.capture')}</li>}
              </ul>
              {!isFree ? <p className="mt-4 text-sm font-semibold text-ink-600">{t('plans.comingSoon')}</p> : !principal ? (
                <Button className="mt-4" onClick={() => navigate('/login', { state: { returnTo: '/plans' } })}>{t('plans.stayFree')}</Button>
              ) : canDowngrade ? (
                <Button className="mt-4" variant="secondary" loading={switchPlan.isPending} onClick={() => {
                  if (window.confirm(t('plans.confirmDowngrade'))) switchPlan.mutate(plan.code);
                }}>{t('plans.downgrade')}</Button>
              ) : null}
            </section>
          );
        })}
      </div>
      {catalogue && (
        <section className="mt-6">
          <h2 id="plan-credit-costs" className="font-semibold">{t('plans.creditCosts')}</h2>
          <div className="mt-2 overflow-x-auto">
            <table aria-labelledby="plan-credit-costs" className="w-full text-left text-sm">
              <thead><tr className="border-b border-ink-200">
                <th scope="col" className="p-2">{t('plans.creditJob')}</th>
                {planModes.map((mode) => <th scope="col" className="p-2" key={mode}>{t(`plans.mode.${mode}`)}</th>)}
              </tr></thead>
              <tbody>
                {planJobs.map((job) => (
                  <tr className="border-b border-ink-200" key={job}>
                    <th scope="row" className="p-2 font-medium">{t(`plans.job.${job}`)}</th>
                    {planModes.map((mode) => <td className="p-2" key={mode}>{planCreditCost(catalogue, job, mode) ?? t('plans.unavailable')}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-xs text-ink-500">{t('plans.capabilityNote')}</p>
        </section>
      )}
    </div>
  );
}
