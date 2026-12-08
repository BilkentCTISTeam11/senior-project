import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../../lib/localNames';
import { Link, Navigate } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  type PlanCard,
  type PlanOverview,
  type QuotaKey,
  useSwitchPlan,
  useVendorPlan,
} from '../../vendor/account.api';
import { Panel } from '../../vendor/components/ReviewParts';
import { toErrorText } from '../../lib/errorText';

const QUOTA_ORDER: QuotaKey[] = ['products', 'ai', 'models', 'visualSearch'];
const WARN_AT = 0.8;

const fmt = (value: number, locale: string) => value.toLocaleString(locale);

/**
 * V27 Plan ve Kota [FR-SUB-01, FR-SUB-02, FR-SUB-03]: compare the plans (no payment, the plan changes straight
 * away) and follow how much of this month's quota is used. Only the account owner changes the plan.
 */
export function VendorPlanPage() {
  const { t, i18n } = useTranslation();
  const { isOwner, canWrite, vendor } = useVendorAccess();
  const plan = useVendorPlan();
  const change = useSwitchPlan();
  const cards = useRef<HTMLDivElement>(null);
  const [now] = useState(() => Date.now());
  const data = plan.data;
  const locale = i18n.language;

  const limitText = (value: number | null) =>
    value === null ? t('vendorPlan.unlimited') : fmt(value, locale);
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });

  // The line closest to its limit drives the "approaching limit" notice.
  const hottest = data?.usage
    .filter((u) => u.limit !== null && u.limit > 0)
    .map((u) => ({ ...u, ratio: u.used / (u.limit as number) }))
    .sort((a, b) => b.ratio - a.ratio)[0];
  const daysLeft = data
    ? Math.max(0, Math.ceil((new Date(data.period.end).getTime() - now) / 86_400_000))
    : 0;

  const errorText = (error: unknown) =>
    isApiError(error)
      ? toErrorText(t, error, 'vendorPlan')
      : t('common.error');

  // S4-01: the panel demo store has no plan page (no plan name, no price); its links are hidden, a typed URL goes home.
  if (vendor.entitlements.planHidden || data?.planHidden) return <Navigate to="/vendor" replace />;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorPlan.title')}
          </h1>
          <p className="text-sm text-ink-500">
            {t(data?.application ? 'vendorPlan.application.subtitle' : 'vendorPlan.subtitle')}
          </p>
        </div>
        {!data?.application && (
        <Button
          size="sm"
          disabled={!isOwner || !canWrite}
          title={!isOwner ? t('vendorPlan.ownerOnly') : undefined}
          onClick={() => cards.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        >
          {t('vendorPlan.change')}
        </Button>
        )}
      </div>

      {plan.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void plan.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {plan.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {change.isError && <Alert tone="danger">{errorText(change.error)}</Alert>}
      {!isOwner && data && !data.application && <Alert tone="info">{t('vendorPlan.ownerOnly')}</Alert>}

      {data?.application && <ApplicationState status={data.vendorStatus} />}

      {data && !data.application && (
        <>
          <div
            ref={cards}
            className="grid scroll-mt-6 gap-4 md:grid-cols-3"
            data-testid="plan-cards"
          >
            {data.plans.map((p) => (
              <PlanTile
                key={p.id}
                plan={p}
                current={p.id === data.currentPlanId}
                locale={locale}
                disabled={!isOwner || !canWrite}
                loading={change.isPending && change.variables === p.code}
                onSelect={() => change.mutate(p.code)}
              />
            ))}
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_480px]">
            <Panel
              title={t('vendorPlan.usage')}
              action={
                <span className="text-xs font-medium text-ink-500">
                  {day(data.period.start)} –{' '}
                  {day(new Date(new Date(data.period.end).getTime() - 1).toISOString())}
                </span>
              }
            >
              <ul className="space-y-5">
                {QUOTA_ORDER.map((key) => {
                  const line = data.usage.find((u) => u.key === key);
                  if (!line) return null;
                  const ratio =
                    line.limit === null || line.limit === 0
                      ? 0
                      : Math.min(1, line.used / line.limit);
                  const hot =
                    line.limit !== null && line.limit > 0 && line.used / line.limit >= WARN_AT;
                  return (
                    <li key={key} data-testid={`quota-${key}`}>
                      <div className="mb-1.5 flex items-baseline justify-between text-sm">
                        <span className="font-medium text-ink-700">
                          {t(`vendorPlan.quota.${key}`)}
                        </span>
                        <span
                          className={cn('font-semibold', hot ? 'text-warning-600' : 'text-ink-950')}
                        >
                          {fmt(line.used, locale)} / {limitText(line.limit)}
                        </span>
                      </div>
                      <div
                        className="h-2 overflow-hidden rounded-full bg-ink-100"
                        role="progressbar"
                        aria-label={t(`vendorPlan.quota.${key}`)}
                        aria-valuemin={0}
                        aria-valuemax={line.limit ?? undefined}
                        aria-valuenow={line.used}
                      >
                        <div
                          className={cn(
                            'h-full rounded-full',
                            hot ? 'bg-warning-600' : 'bg-emerald-500',
                          )}
                          style={{ width: `${ratio * 100}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-5 text-xs text-ink-500">{t('vendorPlan.usageNote')}</p>
            </Panel>

            <section
              className={cn(
                'rounded-xl border p-[18px]',
                hottest && hottest.ratio >= WARN_AT
                  ? 'border-warning-600/30 bg-copper-100/40'
                  : 'border-ink-200 bg-emerald-100/40',
              )}
            >
              <h2
                className={cn(
                  'text-xl font-semibold',
                  hottest && hottest.ratio >= WARN_AT ? 'text-warning-600' : 'text-emerald-600',
                )}
              >
                {hottest && hottest.ratio >= WARN_AT
                  ? t('vendorPlan.nearLimit')
                  : t('vendorPlan.comfortable')}
              </h2>
              <p className="mt-2 text-sm text-ink-700">
                {hottest && hottest.ratio >= WARN_AT
                  ? t('vendorPlan.nearLimitBody', {
                      quota: t(`vendorPlan.quota.${hottest.key}`),
                      percent: Math.round(hottest.ratio * 100),
                    })
                  : t('vendorPlan.comfortableBody')}
              </p>
              <div className="mt-4 rounded-lg bg-white/70 px-4 py-3 text-sm text-ink-700">
                <p className="font-semibold text-ink-950">{t('vendorPlan.period')}</p>
                <p>{t('vendorPlan.periodBody', { count: daysLeft, date: day(data.period.end) })}</p>
              </div>
              <Button
                className="mt-5"
                size="sm"
                onClick={() =>
                  cards.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
              >
                {t('vendorPlan.explore')}
              </Button>
            </section>
          </div>

          <p className="text-xs text-ink-500">
            <Link to="/vendor/settings" className="font-semibold text-emerald-600 hover:underline">
              {t('vendorPlan.toSettings')}
            </Link>
          </p>
        </>
      )}
    </section>
  );
}

/**
 * P7 (D3): an applicant is offered no plan and no price. Listing terms are written separately once the company is
 * incorporated, so the page only says where the application stands.
 */
function ApplicationState({ status }: { status: PlanOverview['vendorStatus'] }) {
  const { t } = useTranslation();
  const key = status === 'PENDING' ? 'pending' : status === 'APPROVED' ? 'approved' : 'closed';
  return (
    <section
      className="rounded-xl border border-ink-200 bg-white p-6"
      data-testid="plan-application"
      aria-labelledby="plan-application-title"
    >
      <h2 id="plan-application-title" className="text-xl font-semibold text-ink-950">
        {t(`vendorPlan.application.title_${key}`)}
      </h2>
      <p className="mt-2 text-sm text-ink-700">{t('vendorPlan.application.terms')}</p>
      <p className="mt-2 text-sm text-ink-500">{t(`vendorPlan.application.body_${key}`)}</p>
      <p className="mt-5 text-xs text-ink-500">
        <Link to="/vendor" className="font-semibold text-emerald-600 hover:underline">
          {t('vendorPlan.application.toHome')}
        </Link>
      </p>
    </section>
  );
}

function PlanTile({
  plan,
  current,
  locale,
  disabled,
  loading,
  onSelect,
}: {
  plan: PlanCard;
  current: boolean;
  locale: string;
  disabled: boolean;
  loading: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const num = (value: number | null) =>
    value === null ? t('vendorPlan.unlimited') : value.toLocaleString(locale);
  const price =
    plan.price === 0
      ? t('vendorPlan.free')
      : `${plan.price.toLocaleString(locale)} ₺ / ${t(`vendorPlan.period_${plan.period}`)}`;
  return (
    <article
      className={cn(
        'flex flex-col rounded-xl border p-6',
        current ? 'border-emerald-500 bg-emerald-100/50' : 'border-ink-200 bg-white',
      )}
      data-testid={`plan-${plan.code}`}
    >
      <span
        className={cn(
          'inline-flex h-7 w-fit items-center rounded-full px-3 text-xs font-semibold',
          current ? 'bg-emerald-500 text-white' : 'bg-ink-100 text-ink-700',
        )}
      >
        {current ? t('vendorPlan.currentPlan') : t('vendorPlan.plan')}
      </span>
      <h2 className="mt-4 text-[26px] font-bold text-ink-950">{planName(t, plan)}</h2>
      <p className="mt-1 text-sm text-ink-500">
        {t('vendorPlan.summary', {
          products: num(plan.listingQuota),
          models: num(plan.modelQuota),
        })}
      </p>
      <p className="mt-1 text-sm font-semibold text-emerald-600">{price}</p>
      <ul className="mt-4 divide-y divide-ink-200 border-t border-ink-200 text-sm">
        <li className="py-2.5 font-semibold text-ink-950">
          {t('vendorPlan.ai', {
            count: plan.aiAllowance,
            value: plan.aiAllowance.toLocaleString(locale),
          })}
        </li>
        <li className="py-2.5 text-ink-700">
          {t('vendorPlan.visualSearch', { value: num(plan.visualSearchQuota) })}
        </li>
        <li className="py-2.5 text-ink-500">{t('vendorPlan.noCard')}</li>
      </ul>
      <div className="mt-auto pt-5">
        {current ? (
          <span className="inline-flex h-10 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950">
            {t('vendorPlan.active')}
          </span>
        ) : (
          <Button size="sm" disabled={disabled} loading={loading} onClick={onSelect}>
            {t('vendorPlan.select')}
          </Button>
        )}
      </div>
    </article>
  );
}
